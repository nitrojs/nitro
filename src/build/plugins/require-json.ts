import type { Nitro } from "nitro/types";
import type { Plugin } from "rollup";
import type { Plugin as VitePlugin } from "vite";
import type * as ESTree from "oxbox";
import MagicString from "magic-string";
import { viteDepPaths } from "../vite/_import.ts";
import { importOXC, isImportMetaURL, walkAST } from "../../utils/oxc.ts";
import { RESOLVED_RE as RAW_RE } from "./raw.ts";

// Packages such as `css-tree` and `csso` load JSON files relative to their own module
// (`createRequire(import.meta.url)("../data/patch.json")`). Once bundled, these paths point next
// to the output chunk, so the calls are rewritten to JSON imports, which are bundled.
// https://github.com/nitrojs/nitro/issues/5257

// Evaluated by the bundler before calling into JS, so only modules holding a reference are parsed.
// No `\b`: word boundaries make Rolldown's (Rust) code filter several times slower.
const CREATE_REQUIRE_RE = /createRequire[\s\S]*?import\.meta\.url/;

const JSON_LITERAL_RE = /\.json["']/;

const JS_ID_RE = /\.[cm]?[jt]sx?(\?.*)?$/;

const MODULE_IDS = new Set(["module", "node:module"]);

const IMPORT_PREFIX = "__nitro_require_json_";

type RequireBinding = {
  declaration: ESTree.VariableDeclaration;
  declarator: ESTree.VariableDeclarator;
  calls: ESTree.CallExpression[];
  /** Referenced other than as the callee of a call (`require.resolve`, ...) */
  used: boolean;
  /** Reassigned, shadowed or passed around: the calls of the name might not be this binding's */
  escapes: boolean;
};

export async function requireJSON(
  nitro: Nitro
): Promise<Plugin & Pick<VitePlugin, "perEnvironmentStartEndDuringDev">> {
  let oxc = await importOXC({ dir: nitro.options.rootDir, paths: viteDepPaths(nitro) });

  return {
    name: "nitro:require-json",
    // With `nitro/vite`, the running `vite` is only known once its config is resolved
    perEnvironmentStartEndDuringDev: true,
    async buildStart() {
      oxc = await importOXC({ dir: nitro.options.rootDir, paths: viteDepPaths(nitro) });
    },
    transform: {
      filter: {
        id: { include: JS_ID_RE, exclude: [/^\0/, RAW_RE] },
        code: CREATE_REQUIRE_RE,
      },
      async handler(code, id) {
        if (
          !JS_ID_RE.test(id) ||
          id.startsWith("\0") ||
          RAW_RE.test(id) ||
          !CREATE_REQUIRE_RE.test(code)
        ) {
          return; // In case the builder does not support filters
        }
        if (!JSON_LITERAL_RE.test(code)) {
          return;
        }
        const filename = id.split("?")[0]!;
        const { program, errors } = oxc.parseSync(filename, code);
        if (errors.length > 0) {
          this.warn(
            `Could not parse \`${filename}\` to inline JSON files loaded with \`createRequire(import.meta.url)\`: ${errors[0]!.message}`
          );
          return;
        }

        const { bindings, directCalls } = findRequires(program);
        const calls = [...bindings.values()].flatMap((binding) =>
          binding.escapes ? [] : binding.calls
        );
        calls.push(...directCalls);
        if (calls.length === 0) {
          return;
        }

        // Missing files (optional `require` in a `try` block) are left to fail at runtime, and
        // external ones keep resolving from the traced `node_modules`
        const resolved = new Map<string, boolean>();
        for (const call of calls) {
          const specifier = jsonSpecifier(call);
          if (specifier !== undefined && !resolved.has(specifier)) {
            const resolution = await this.resolve(specifier, id);
            resolved.set(specifier, !!resolution && !resolution.external);
          }
        }

        const s = new MagicString(code);
        const imports = new Map<string, string>();
        let index = 0;
        const rewrite = (call: ESTree.CallExpression): boolean => {
          const specifier = jsonSpecifier(call);
          if (specifier === undefined || !resolved.get(specifier)) {
            return false;
          }
          let name = imports.get(specifier);
          if (!name) {
            do {
              name = `${IMPORT_PREFIX}${index++}`;
            } while (code.includes(name));
            imports.set(specifier, name);
          }
          s.update(call.start, call.end, name);
          return true;
        };

        for (const call of directCalls) {
          rewrite(call);
        }
        for (const binding of bindings.values()) {
          if (binding.escapes) {
            continue;
          }
          const rewritten = binding.calls.filter((call) => rewrite(call)).length;
          // `createRequire` is not called anymore when all its calls are inlined
          if (
            rewritten > 0 &&
            rewritten === binding.calls.length &&
            !binding.used &&
            binding.declaration.declarations.length === 1
          ) {
            s.remove(binding.declaration.start, binding.declaration.end);
          }
        }

        if (imports.size === 0) {
          return;
        }
        // JSON modules have no side effects, so hoisting them does not change the evaluation order
        const first = program.body.find(
          (statement) => statement.type !== "ExpressionStatement" || !statement.directive
        )!;
        s.appendLeft(
          first.start,
          [...imports]
            .map(([specifier, name]) => `import ${name} from ${JSON.stringify(specifier)};\n`)
            .join("")
        );

        return {
          code: s.toString(),
          map: s.generateMap({ hires: true, source: filename }).toString(),
        };
      },
    },
  };
}

function findRequires(program: ESTree.Program): {
  bindings: Map<string, RequireBinding>;
  directCalls: ESTree.CallExpression[];
} {
  const bindings = new Map<string, RequireBinding>();
  const directCalls: ESTree.CallExpression[] = [];
  const directCallNames = new Map<ESTree.CallExpression, string>();
  // Names of `createRequire` (or of the `module` namespace) that might be another binding
  const shadowed = new Set<string>();

  // import { createRequire } from "node:module" / import * as module from "node:module"
  const factories = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || !MODULE_IDS.has(statement.source.value)) {
      continue;
    }
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier") {
        namespaces.add(specifier.local.name);
        continue;
      }
      const imported =
        specifier.imported.type === "Identifier"
          ? specifier.imported.name
          : specifier.imported.value;
      if (imported === "createRequire") {
        factories.add(specifier.local.name);
      }
    }
  }
  if (factories.size === 0 && namespaces.size === 0) {
    return { bindings, directCalls };
  }

  // Local name of the `createRequire` import (or of the namespace) the node calls
  const createRequireName = (node: ESTree.Node): string | undefined => {
    if (
      node.type !== "CallExpression" ||
      node.arguments.length !== 1 ||
      !isImportMetaURL(node.arguments[0]!)
    ) {
      return;
    }
    const callee = node.callee;
    if (callee.type === "Identifier") {
      return factories.has(callee.name) ? callee.name : undefined;
    }
    if (
      callee.type === "MemberExpression" &&
      !callee.computed &&
      callee.object.type === "Identifier" &&
      namespaces.has(callee.object.name) &&
      callee.property.type === "Identifier" &&
      callee.property.name === "createRequire"
    ) {
      return callee.object.name;
    }
  };

  // const require = createRequire(import.meta.url) (top-level only)
  for (const statement of program.body) {
    if (statement.type !== "VariableDeclaration") {
      continue;
    }
    for (const declarator of statement.declarations) {
      if (
        declarator.id.type === "Identifier" &&
        declarator.init &&
        createRequireName(declarator.init)
      ) {
        bindings.set(declarator.id.name, {
          declaration: statement,
          declarator,
          calls: [],
          used: false,
          escapes: false,
        });
      }
    }
  }

  walkAST<ESTree.Node>(program, (node, parent, key) => {
    // createRequire(import.meta.url)("./file.json")
    if (node.type === "CallExpression") {
      const name = createRequireName(node.callee);
      if (name) {
        directCallNames.set(node, name);
      }
      return;
    }
    if (node.type !== "Identifier") {
      return;
    }
    if (
      (factories.has(node.name) || namespaces.has(node.name)) &&
      !isNotReference(parent, key) &&
      !parent?.type.startsWith("Import") &&
      !(parent?.type === "CallExpression" && key === "callee") &&
      !(parent?.type === "MemberExpression" && key === "object")
    ) {
      shadowed.add(node.name);
    }
    const binding = bindings.get(node.name);
    if (!binding || node === binding.declarator.id || isNotReference(parent, key)) {
      return;
    }
    if (parent?.type === "CallExpression" && key === "callee") {
      binding.calls.push(parent);
    } else if (parent?.type === "MemberExpression" && key === "object") {
      binding.used = true;
    } else {
      binding.escapes = true;
    }
  });

  for (const [call, name] of directCallNames) {
    if (!shadowed.has(name)) {
      directCalls.push(call);
    }
  }

  return { bindings, directCalls };
}

// require("./file.json")
function jsonSpecifier(call: ESTree.CallExpression): string | undefined {
  const arg = call.arguments[0];
  if (
    call.arguments.length === 1 &&
    arg?.type === "Literal" &&
    typeof arg.value === "string" &&
    arg.value.endsWith(".json")
  ) {
    return arg.value;
  }
}

// Identifiers that are names rather than references (`obj.require`, `{ require: 1 }`, ...)
function isNotReference(parent: ESTree.Node | undefined, key: string | undefined): boolean {
  switch (parent?.type) {
    case "MemberExpression": {
      return key === "property" && !parent.computed;
    }
    case "Property": {
      return key === "key" && !parent.computed && !parent.shorthand;
    }
    case "MethodDefinition":
    case "PropertyDefinition":
    case "AccessorProperty": {
      return key === "key" && !parent.computed;
    }
    case "ImportSpecifier": {
      return key === "imported";
    }
    case "ExportSpecifier": {
      return key === "exported";
    }
    case "MetaProperty": {
      return true;
    }
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement": {
      return key === "label";
    }
  }
  return false;
}
