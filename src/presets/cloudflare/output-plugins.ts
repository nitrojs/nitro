import type { Plugin } from "rollup";
import type * as ESTree from "oxbox";
import MagicString from "magic-string";
import { importOXC, walkAST } from "../../utils/oxc.ts";

// Some bundlers (e.g. rolldown-vite) emit `createRequire(import.meta.url)` in
// shared chunks, and dependencies often resolve adjacent paths with
// `new URL("./file", import.meta.url)`. On Cloudflare Workers `import.meta.url`
// is `undefined`, which causes both to throw at runtime. Those call sites are
// rewritten to fall back to a synthetic `file:///` URL so that `createRequire`
// and `new URL` succeed at module load time.
// Ref: https://github.com/nitrojs/nitro/issues/4132
// Ref: https://github.com/nitrojs/nitro/issues/5148
//
// When code-splitting is enabled, bundlers also hoist externalized `node:*`
// built-in imports as bare side-effect imports (`import "node:buffer"`) into
// entry and chunk files. These are no-ops (Node.js built-ins have no meaningful
// module-level side effects) but they can cause issues on worker runtimes where
// `node:*` modules may not be available or trigger unnecessary warnings.
//
// All rewrites target syntax, so they run on the parsed chunk rather than on
// its text: chunks also carry module sources as string and template data, and
// replacing inside those corrupts the data they ship.
// Ref: https://github.com/nitrojs/nitro/issues/4526
export function cloudflareOutputRewrites(): Plugin {
  return {
    name: "nitro:cloudflare-output-rewrites",
    renderChunk: {
      // After minification, so that renamed and single-line call sites are covered
      order: "post",
      async handler(code, chunk, options) {
        if (!mayNeedRewrites(code)) {
          return;
        }
        const { parseSync } = await importOXC();
        const { program, errors } = parseSync(chunk.fileName, code);
        if (errors.length > 0) {
          this.warn(
            `Could not parse \`${chunk.fileName}\` to apply cloudflare output rewrites: ${errors[0]!.message}`
          );
          return;
        }

        const edits = collectEdits(program);
        if (edits.length === 0) {
          return;
        }

        const s = new MagicString(code);
        for (const { start, end, content } of edits) {
          if (content === undefined) {
            s.remove(start, end);
          } else {
            s.update(start, end, content);
          }
        }

        return {
          code: s.toString(),
          map: options.sourcemap
            ? s.generateMap({ hires: "boundary", source: chunk.fileName }).toString()
            : undefined,
        };
      },
    },
  };
}

// Only a chunk that can hold a match is worth parsing: parsing is the whole cost
// of these rewrites, and a typical worker build has a handful of such chunks.
const BARE_NODE_IMPORT_HINT_RE = /import\s*["']node:/;
function mayNeedRewrites(code: string): boolean {
  return (
    BARE_NODE_IMPORT_HINT_RE.test(code) ||
    (code.includes("import.meta.url") && (code.includes("createRequire") || code.includes("URL")))
  );
}

const IMPORT_META_URL_GUARD = 'import.meta.url || "file:///"';

// `content` is the replacement text, or `undefined` to remove the range
type Edit = { start: number; end: number; content?: string };

function collectEdits(program: ESTree.Program): Edit[] {
  const edits: Edit[] = [];

  // Minifiers rename imported bindings, so call sites are matched against them
  // rather than against the unminified names alone.
  const createRequireNames = new Set<string>(["createRequire"]);
  // Namespace imports of `node:module` (e.g. Rspack externals): `ns.createRequire(...)`
  const moduleNamespaces = new Set<string>();
  const urlNames = new Set<string>(["URL"]);
  // Global and `node:url` namespace access: `globalThis.URL(...)`, `ns.URL(...)`
  const urlNamespaces = new Set<string>(["globalThis"]);
  for (const node of program.body) {
    if (node.type !== "ImportDeclaration") {
      continue;
    }
    if (node.specifiers.length === 0 && node.source.value.startsWith("node:")) {
      edits.push({ start: node.start, end: node.end });
      continue;
    }
    for (const specifier of node.specifiers) {
      if (specifier.type === "ImportSpecifier") {
        const name = importedName(specifier);
        if (name === "createRequire") {
          createRequireNames.add(specifier.local.name);
        } else if (name === "URL" && /^(node:)?url$/.test(node.source.value)) {
          urlNames.add(specifier.local.name);
        }
      } else if (specifier.type === "ImportNamespaceSpecifier") {
        if (/^(node:)?module$/.test(node.source.value)) {
          moduleNamespaces.add(specifier.local.name);
        } else if (/^(node:)?url$/.test(node.source.value)) {
          urlNamespaces.add(specifier.local.name);
        }
      }
    }
  }

  walkAST<ESTree.Node>(program, (node) => {
    if (node.type === "CallExpression") {
      const arg = node.arguments[0];
      if (
        isCallee(node.callee, createRequireNames, moduleNamespaces, "createRequire") &&
        node.arguments.length === 1 &&
        arg &&
        isImportMetaURL(arg)
      ) {
        edits.push({ start: arg.start, end: arg.end, content: IMPORT_META_URL_GUARD });
      }
    } else if (node.type === "NewExpression") {
      const arg = node.arguments[1];
      if (
        isCallee(node.callee, urlNames, urlNamespaces, "URL") &&
        node.arguments.length === 2 &&
        node.arguments[0]?.type !== "SpreadElement" &&
        arg &&
        isImportMetaURL(arg)
      ) {
        edits.push({ start: arg.start, end: arg.end, content: IMPORT_META_URL_GUARD });
      }
    }
  });

  return edits;
}

// `fn`, `ns.fn` and `(0, ns.fn)`
function isCallee(
  callee: ESTree.Node,
  names: Set<string>,
  namespaces: Set<string>,
  property: string
): boolean {
  if (callee.type === "ParenthesizedExpression") {
    return isCallee(callee.expression, names, namespaces, property);
  }
  if (callee.type === "SequenceExpression") {
    return isCallee(callee.expressions.at(-1)!, names, namespaces, property);
  }
  if (callee.type === "Identifier") {
    return names.has(callee.name);
  }
  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    namespaces.has(callee.object.name) &&
    callee.property.type === "Identifier" &&
    callee.property.name === property
  );
}

function importedName(specifier: ESTree.ImportSpecifier): string {
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : String(specifier.imported.value);
}

function isImportMetaURL(node: ESTree.Node): boolean {
  if (node.type === "ParenthesizedExpression") {
    return isImportMetaURL(node.expression);
  }
  return (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.object.type === "MetaProperty" &&
    node.object.meta.name === "import" &&
    node.object.property.name === "meta" &&
    node.property.type === "Identifier" &&
    node.property.name === "url"
  );
}
