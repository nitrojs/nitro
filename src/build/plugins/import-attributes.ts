import type { Nitro } from "nitro/types";
import type { Plugin } from "rollup";
import type { Plugin as VitePlugin } from "vite";
import type * as ESTree from "oxbox";
import MagicString from "magic-string";
import { viteDepPaths } from "../vite/_import.ts";
import { importOXC, walkAST } from "../../utils/oxc.ts";
import { RESOLVED_RE as RAW_RE } from "./raw.ts";
import { needsTransformSourcemaps } from "./sourcemap.ts";

// Bundlers parse the syntax but do not implement the semantics, so imports with a
// `bytes` or `text` type attribute are rewritten to the internal prefixes of the raw plugin.
// https://github.com/tc39/proposal-import-bytes
// https://github.com/tc39/proposal-import-text

const TYPES = ["bytes", "text"] as const;
type ImportType = (typeof TYPES)[number];

const ATTR_RE = /["']?type["']?\s*:\s*["'](bytes|text)["']/;
const CLAUSE_KEYWORD_RE = /with|assert|\\[ux]/g;
const LINE_TERMINATOR_RE = /[\n\r\u2028\u2029]/g;
const BLOCK_COMMENT_END_RE = /\*\//g;
const JS_ID_RE = /\.[cm]?[jt]sx?(\?.*)?$/;

// A module specifier with a `bytes` or `text` type attribute
type TypedImport = {
  source: ESTree.StringLiteral;
  type: ImportType;
  // End of the syntax trailing the specifier (options argument or attributes clause)
  end: number;
};

type Comment = { start: number; end: number };

export async function importAttributes(
  nitro: Nitro
): Promise<Plugin & Pick<VitePlugin, "perEnvironmentStartEndDuringDev">> {
  let oxc = await importOXC({ dir: nitro.options.rootDir, paths: viteDepPaths(nitro) });
  const sourcemap = needsTransformSourcemaps(nitro);

  return {
    name: "nitro:import-attributes",
    // With `nitro/vite`, the running `vite` is only known once its config is resolved
    // (Vite only runs `buildStart` of the `client` environment in dev by default)
    perEnvironmentStartEndDuringDev: true,
    async buildStart() {
      oxc = await importOXC({ dir: nitro.options.rootDir, paths: viteDepPaths(nitro) });
    },
    transform: {
      order: "pre",
      filter: {
        // Raw modules are file contents rather than source code. Their ids end with a `.js`
        // suffix, so without excluding them, files imported as text would be rewritten too.
        id: { include: JS_ID_RE, exclude: RAW_RE },
        code: ATTR_RE,
      },
      handler(code, id) {
        if (!JS_ID_RE.test(id) || RAW_RE.test(id) || !ATTR_RE.test(code)) {
          return; // In case the builder does not support filters
        }
        // `type: "text"` alone is common in UI code
        if (!hasAttributesClause(code)) {
          return;
        }
        const filename = id.split("?")[0]!;
        const { program, comments, errors } = oxc.parseSync(filename, code);
        if (errors.length > 0) {
          this.warn(
            `Could not parse \`${filename}\` to transform \`bytes\` and \`text\` import attributes: ${errors[0]!.message}`
          );
          return;
        }

        const imports = findTypedImports(program, code, comments);
        if (imports.length === 0) {
          return;
        }

        const s = new MagicString(code);
        for (const { source, type, end } of imports) {
          s.update(source.start, source.end, JSON.stringify(`${type}:${source.value}`));
          s.remove(source.end, end);
        }

        return {
          code: s.toString(),
          map: sourcemap ? s.generateMap({ hires: true, source: filename }).toString() : undefined,
        };
      },
    },
  };
}

function findTypedImports(
  program: ESTree.Program,
  code: string,
  comments: Comment[]
): TypedImport[] {
  const imports: TypedImport[] = [];
  walkAST<ESTree.Node>(program, (node) => {
    switch (node.type) {
      // import("./file", { with: { type: "bytes" } })
      case "ImportExpression": {
        const options = node.options;
        if (!isStringLiteral(node.source) || options?.type !== "ObjectExpression") {
          return;
        }
        const type = optionsType(options);
        if (type) {
          imports.push({ source: node.source, type, end: options.end });
        }
        return;
      }
      // import x from "./file" with { type: "bytes" } (also `export ... from`)
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration": {
        const lastAttr = node.attributes.at(-1);
        const type = attributesType(node.attributes);
        if (!node.source || !lastAttr || !type) {
          return;
        }
        const end = clauseEnd(code, lastAttr.end, comments);
        if (end !== undefined) {
          imports.push({ source: node.source, type, end });
        }
      }
    }
  });
  return imports;
}

// Whether a `with` or `assert` keyword (or option key) is followed by `{`, past whitespace and
// comments. Comment ends are looked up in sorted lists and whitespace ends are reused, so the
// scan does not go over the same code for each keyword. Escapes (e.g. a `"w\u0069th"` key) are
// left to the parser.
function hasAttributesClause(code: string): boolean {
  let blockEnds: number[] | undefined;
  let lineEnds: number[] | undefined;
  const spaceEnds = new Map<number, number>();
  for (const match of code.matchAll(CLAUSE_KEYWORD_RE)) {
    if (match[0][0] === "\\") {
      return true;
    }
    let i = match.index + match[0].length;
    if (code[i] === '"' || code[i] === "'") {
      i++;
    }
    let colon = false;
    while (i < code.length) {
      const char = code[i]!;
      if (char === "{") {
        return true;
      }
      if (char === ":" && !colon) {
        colon = true;
        i++;
      } else if (code.startsWith("/*", i)) {
        blockEnds ??= indexesOf(code, BLOCK_COMMENT_END_RE);
        const end = firstFrom(blockEnds, i + 2);
        if (end === undefined) {
          return true; // Unterminated: left to the parser
        }
        i = end + 2;
      } else if (code.startsWith("//", i)) {
        lineEnds ??= indexesOf(code, LINE_TERMINATOR_RE);
        i = (firstFrom(lineEnds, i + 2) ?? code.length) + 1;
      } else if (/\s/.test(char)) {
        let end = spaceEnds.get(i);
        if (end === undefined) {
          end = i + 1;
          while (end < code.length && /\s/.test(code[end]!)) {
            end++;
          }
          spaceEnds.set(i, end);
        }
        i = end;
      } else {
        break;
      }
    }
  }
  return false;
}

function indexesOf(code: string, re: RegExp): number[] {
  return Array.from(code.matchAll(re), (match) => match.index);
}

// First of the sorted `indexes` that is at least `from`
function firstFrom(indexes: number[], from: number): number | undefined {
  let low = 0;
  let high = indexes.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (indexes[mid]! < from) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return indexes[low];
}

// The `with { ... }` clause has no node of its own: its closing brace is the first
// `}` following the last attribute that is not part of a comment.
function clauseEnd(code: string, from: number, comments: Comment[]): number | undefined {
  for (let i = code.indexOf("}", from); i !== -1; i = code.indexOf("}", i + 1)) {
    if (!comments.some((comment) => i >= comment.start && i < comment.end)) {
      return i + 1;
    }
  }
}

function attributesType(attributes: ESTree.ImportAttribute[]): ImportType | undefined {
  for (const attr of attributes) {
    const key = attr.key.type === "Identifier" ? attr.key.name : attr.key.value;
    if (key === "type" && isImportType(attr.value.value)) {
      return attr.value.value;
    }
  }
}

function optionsType(options: ESTree.ObjectExpression): ImportType | undefined {
  const withOption = findProperty(options, "with");
  if (withOption?.type !== "ObjectExpression") {
    return;
  }
  const type = findProperty(withOption, "type");
  if (type && isStringLiteral(type) && isImportType(type.value)) {
    return type.value;
  }
}

function findProperty(node: ESTree.ObjectExpression, name: string): ESTree.Expression | undefined {
  for (const prop of node.properties) {
    if (prop.type !== "Property" || prop.computed) {
      continue;
    }
    const key =
      prop.key.type === "Identifier"
        ? prop.key.name
        : isStringLiteral(prop.key)
          ? prop.key.value
          : undefined;
    if (key === name) {
      return prop.value;
    }
  }
}

function isStringLiteral(node: ESTree.Node): node is ESTree.StringLiteral {
  return node.type === "Literal" && typeof (node as ESTree.StringLiteral).value === "string";
}

function isImportType(value: string): value is ImportType {
  return TYPES.includes(value as ImportType);
}
