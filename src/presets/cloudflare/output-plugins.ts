import type { Plugin } from "rollup";
import type * as ESTree from "oxbox";
import MagicString from "magic-string";
import { importOXC } from "../../utils/oxc.ts";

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
const IMPORT_META_URL_HINT_RE =
  /\bimport(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*\.(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*meta(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*\.(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*url\b/;
function mayNeedRewrites(code: string): boolean {
  return (
    BARE_NODE_IMPORT_HINT_RE.test(code) ||
    ((code.includes("createRequire") || code.includes("URL")) &&
      (code.includes("import.meta.url") || IMPORT_META_URL_HINT_RE.test(code)))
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
  const moduleBindings = new Map<string, UrlBinding>();
  const tracked = new Set<string>(["URL", "globalThis"]);

  for (const node of program.body) {
    if (node.type !== "ImportDeclaration") {
      continue;
    }
    if (node.specifiers.length === 0 && node.source.value.startsWith("node:")) {
      edits.push({ start: node.start, end: node.end });
      continue;
    }
    const isUrlModule = /^(node:)?url$/.test(node.source.value);
    const isModulePkg = /^(node:)?module$/.test(node.source.value);
    for (const specifier of node.specifiers) {
      const local = specifier.local.name;
      if (specifier.type === "ImportSpecifier") {
        const name = importedName(specifier);
        if (name === "createRequire") {
          createRequireNames.add(local);
        }
        if (isUrlModule && name === "URL") {
          moduleBindings.set(local, "url");
          tracked.add(local);
        } else if (isUrlModule && name === "default") {
          moduleBindings.set(local, "url-ns");
          tracked.add(local);
        } else if (tracked.has(local)) {
          moduleBindings.set(local, "other");
        }
      } else if (specifier.type === "ImportNamespaceSpecifier") {
        if (isModulePkg) {
          moduleNamespaces.add(local);
        }
        if (isUrlModule) {
          moduleBindings.set(local, "url-ns");
          tracked.add(local);
        } else if (tracked.has(local)) {
          moduleBindings.set(local, "other");
        }
      } else if (specifier.type === "ImportDefaultSpecifier") {
        if (isUrlModule) {
          moduleBindings.set(local, "url-ns");
          tracked.add(local);
        } else if (tracked.has(local)) {
          moduleBindings.set(local, "other");
        }
      }
    }
  }

  collectLexicalBindings(program.body, moduleBindings, tracked, true);
  collectHoistedVarBindings(program.body, moduleBindings, tracked);
  const moduleScope: Scope = { bindings: moduleBindings };

  walkWithScope(program, moduleScope, tracked, (node, scope) => {
    if (node.type === "CallExpression") {
      const arg = node.arguments[0];
      if (
        isCreateRequire(node.callee, createRequireNames, moduleNamespaces) &&
        node.arguments.length === 1 &&
        arg &&
        isImportMetaURL(arg)
      ) {
        edits.push({ start: arg.start, end: arg.end, content: IMPORT_META_URL_GUARD });
      }
    } else if (node.type === "NewExpression") {
      const arg = node.arguments[1];
      if (
        isUrlConstructor(node.callee, scope) &&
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

type UrlBinding = "url" | "url-ns" | "other";
type BindingMap = Map<string, UrlBinding>;

interface Scope {
  parent?: Scope;
  bindings: BindingMap;
}

function enterScope(parent: Scope, bindings: BindingMap): Scope {
  return bindings.size > 0 ? { parent, bindings } : parent;
}

function bindOther(bindings: BindingMap, name: string, tracked: Set<string>): void {
  if (tracked.has(name) && !bindings.has(name)) {
    bindings.set(name, "other");
  }
}

function resolveUrlBinding(scope: Scope, name: string): UrlBinding | undefined {
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) {
      return binding;
    }
  }
  if (name === "URL") {
    return "url";
  }
  if (name === "globalThis") {
    return "url-ns";
  }
}

// `fn`, `ns.fn` and `(0, ns.fn)`
function unwrapCallee(callee: ESTree.Node): ESTree.Node {
  while (callee.type === "ParenthesizedExpression" || callee.type === "SequenceExpression") {
    callee =
      callee.type === "ParenthesizedExpression" ? callee.expression : callee.expressions.at(-1)!;
  }
  return callee;
}

function isCreateRequire(
  callee: ESTree.Node,
  names: Set<string>,
  namespaces: Set<string>
): boolean {
  const target = unwrapCallee(callee);
  if (target.type === "Identifier") {
    return names.has(target.name);
  }
  return (
    target.type === "MemberExpression" &&
    !target.computed &&
    target.object.type === "Identifier" &&
    namespaces.has(target.object.name) &&
    target.property.type === "Identifier" &&
    target.property.name === "createRequire"
  );
}

function isUrlConstructor(callee: ESTree.Node, scope: Scope): boolean {
  const target = unwrapCallee(callee);
  if (target.type === "Identifier") {
    return resolveUrlBinding(scope, target.name) === "url";
  }
  return (
    target.type === "MemberExpression" &&
    target.object.type === "Identifier" &&
    resolveUrlBinding(scope, target.object.name) === "url-ns" &&
    isStaticProperty(target, "URL")
  );
}

function isStaticProperty(member: ESTree.MemberExpression, name: string): boolean {
  if (!member.computed) {
    return member.property.type === "Identifier" && member.property.name === name;
  }
  let prop: ESTree.Node = member.property;
  while (prop.type === "ParenthesizedExpression") {
    prop = prop.expression;
  }
  if (prop.type === "Literal") {
    return prop.value === name;
  }
  return (
    prop.type === "TemplateLiteral" &&
    prop.expressions.length === 0 &&
    prop.quasis[0]?.value.cooked === name
  );
}

function collectPatternNames(
  pattern: ESTree.Node | null | undefined,
  bindings: BindingMap,
  tracked: Set<string>
): void {
  if (!pattern) {
    return;
  }
  if (pattern.type === "Identifier") {
    bindOther(bindings, pattern.name, tracked);
  } else if (pattern.type === "AssignmentPattern") {
    collectPatternNames(pattern.left, bindings, tracked);
  } else if (pattern.type === "RestElement") {
    collectPatternNames(pattern.argument, bindings, tracked);
  } else if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements) {
      collectPatternNames(element, bindings, tracked);
    }
  } else if (pattern.type === "ObjectPattern") {
    for (const prop of pattern.properties) {
      collectPatternNames(
        prop.type === "RestElement" ? prop.argument : prop.value,
        bindings,
        tracked
      );
    }
  } else if (pattern.type === "TSParameterProperty") {
    collectPatternNames(pattern.parameter, bindings, tracked);
  }
}

function collectLexicalBindings(
  statements: Array<ESTree.Directive | ESTree.Statement>,
  bindings: BindingMap,
  tracked: Set<string>,
  allowExports: boolean
): void {
  for (const stmt of statements) {
    const decl =
      allowExports &&
      (stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration")
        ? stmt.declaration
        : stmt;
    if (!decl) {
      continue;
    }
    if (decl.type === "VariableDeclaration" && decl.kind !== "var") {
      for (const item of decl.declarations) {
        collectPatternNames(item.id, bindings, tracked);
      }
    } else if (
      (decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") &&
      decl.id
    ) {
      bindOther(bindings, decl.id.name, tracked);
    }
  }
}

function collectHoistedVarBindings(
  node: ESTree.Node | Array<ESTree.Directive | ESTree.Statement> | null | undefined,
  bindings: BindingMap,
  tracked: Set<string>
): void {
  if (!node) {
    return;
  }
  if (Array.isArray(node)) {
    for (const stmt of node) {
      collectHoistedVarBindings(stmt, bindings, tracked);
    }
    return;
  }
  switch (node.type) {
    case "VariableDeclaration":
      if (node.kind === "var") {
        for (const item of node.declarations) {
          collectPatternNames(item.id, bindings, tracked);
        }
      }
      return;
    case "BlockStatement":
    case "LabeledStatement":
    case "WithStatement":
    case "WhileStatement":
    case "DoWhileStatement":
      collectHoistedVarBindings(node.body, bindings, tracked);
      return;
    case "IfStatement":
      collectHoistedVarBindings(node.consequent, bindings, tracked);
      collectHoistedVarBindings(node.alternate, bindings, tracked);
      return;
    case "ForStatement":
      if (node.init?.type === "VariableDeclaration") {
        collectHoistedVarBindings(node.init, bindings, tracked);
      }
      collectHoistedVarBindings(node.body, bindings, tracked);
      return;
    case "ForInStatement":
    case "ForOfStatement":
      if (node.left.type === "VariableDeclaration") {
        collectHoistedVarBindings(node.left, bindings, tracked);
      }
      collectHoistedVarBindings(node.body, bindings, tracked);
      return;
    case "SwitchStatement":
      for (const item of node.cases) {
        collectHoistedVarBindings(item.consequent, bindings, tracked);
      }
      return;
    case "TryStatement":
      collectHoistedVarBindings(node.block, bindings, tracked);
      collectHoistedVarBindings(node.handler?.body, bindings, tracked);
      collectHoistedVarBindings(node.finalizer, bindings, tracked);
      return;
    case "ExportNamedDeclaration":
      if (node.declaration?.type === "VariableDeclaration") {
        collectHoistedVarBindings(node.declaration, bindings, tracked);
      }
      return;
  }
}

function walkWithScope(
  node: unknown,
  scope: Scope,
  tracked: Set<string>,
  visit: (node: ESTree.Node, scope: Scope) => void
): void {
  if (Array.isArray(node)) {
    for (const child of node) {
      walkWithScope(child, scope, tracked, visit);
    }
    return;
  }
  if (!node || typeof node !== "object") {
    return;
  }
  const record = node as Record<string, unknown>;
  if (typeof record.type !== "string") {
    return;
  }
  const astNode = node as ESTree.Node;
  visit(astNode, scope);

  const walkBlock = (
    statements: Array<ESTree.Directive | ESTree.Statement>,
    parent: Scope,
    hoistVars: boolean
  ) => {
    const bindings = new Map<string, UrlBinding>();
    collectLexicalBindings(statements, bindings, tracked, false);
    if (hoistVars) {
      collectHoistedVarBindings(statements, bindings, tracked);
    }
    walkWithScope(statements, enterScope(parent, bindings), tracked, visit);
  };

  switch (astNode.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression": {
      const paramBindings = new Map<string, UrlBinding>();
      if (astNode.type === "FunctionExpression" && astNode.id) {
        bindOther(paramBindings, astNode.id.name, tracked);
      }
      for (const param of astNode.params) {
        collectPatternNames(param, paramBindings, tracked);
      }
      const fnScope = enterScope(scope, paramBindings);
      walkWithScope(astNode.params, fnScope, tracked, visit);
      if (astNode.body) {
        if (astNode.body.type === "BlockStatement") {
          walkBlock(astNode.body.body, fnScope, true);
        } else {
          walkWithScope(astNode.body, fnScope, tracked, visit);
        }
      }
      return;
    }
    case "ClassExpression":
      if (astNode.id && tracked.has(astNode.id.name)) {
        walkWithScope(astNode.decorators, scope, tracked, visit);
        const classScope: Scope = {
          parent: scope,
          bindings: new Map([[astNode.id.name, "other"]]),
        };
        walkWithScope(astNode.superClass, classScope, tracked, visit);
        walkWithScope(astNode.body, classScope, tracked, visit);
        return;
      }
      break;
    case "StaticBlock":
      walkBlock(astNode.body, scope, true);
      return;
    case "BlockStatement":
      walkBlock(astNode.body, scope, false);
      return;
    case "SwitchStatement": {
      walkWithScope(astNode.discriminant, scope, tracked, visit);
      const switchBindings = new Map<string, UrlBinding>();
      for (const item of astNode.cases) {
        collectLexicalBindings(item.consequent, switchBindings, tracked, false);
      }
      walkWithScope(astNode.cases, enterScope(scope, switchBindings), tracked, visit);
      return;
    }
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement": {
      const head = astNode.type === "ForStatement" ? astNode.init : astNode.left;
      if (head?.type === "VariableDeclaration" && head.kind !== "var") {
        const forBindings = new Map<string, UrlBinding>();
        for (const item of head.declarations) {
          collectPatternNames(item.id, forBindings, tracked);
        }
        const forScope = enterScope(scope, forBindings);
        for (const key in record) {
          if (key !== "parent") {
            walkWithScope(record[key], forScope, tracked, visit);
          }
        }
        return;
      }
      break;
    }
    case "CatchClause":
      if (astNode.param) {
        const catchBindings = new Map<string, UrlBinding>();
        collectPatternNames(astNode.param, catchBindings, tracked);
        const catchScope = enterScope(scope, catchBindings);
        walkWithScope(astNode.param, catchScope, tracked, visit);
        walkWithScope(astNode.body, catchScope, tracked, visit);
        return;
      }
      break;
  }

  for (const key in record) {
    if (key !== "parent") {
      walkWithScope(record[key], scope, tracked, visit);
    }
  }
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
