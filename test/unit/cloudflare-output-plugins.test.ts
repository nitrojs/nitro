import { describe, expect, it } from "vitest";
import { parseSync } from "rolldown/utils";
import type { NormalizedOutputOptions, Plugin, PluginContext, RenderedChunk } from "rollup";
import { cloudflareOutputRewrites } from "../../src/presets/cloudflare/output-plugins.ts";

async function renderChunk(code: string, plugin: Plugin = cloudflareOutputRewrites()) {
  const warnings: string[] = [];
  const hook = plugin.renderChunk;
  const handler = typeof hook === "function" ? hook : hook?.handler;
  // Throws rather than returning `code` unchanged, so that the negative tests
  // below cannot pass by the hook having been dropped or renamed.
  if (!handler) {
    throw new Error("plugin does not implement the `renderChunk` hook");
  }
  const result = await handler.call(
    { warn: (warning: unknown) => warnings.push(String(warning)) } as unknown as PluginContext,
    code,
    { fileName: "index.mjs" } as RenderedChunk,
    { sourcemap: false } as NormalizedOutputOptions,
    { chunks: {} }
  );
  const output = typeof result === "string" ? result : (result?.code ?? code);
  return { output, warnings };
}

// A regex literal holding a quote, a `//` byte pair and braces. Text scanners
// desync on these and then rewrite (or skip) the rest of the chunk wrongly.
const REGEX_LITERALS = String.raw`const enc = /[0-9a-z\-#;\/\?:@&=\+\$,_\.!~\*'\(\)\[\]]/i;
const esc = (s) => s.replace(/<\//g, "<\\/");
const has = (x) => /{/.test(x) && x / 2 > 1;
`;

describe("cloudflareOutputRewrites", () => {
  describe("createRequire", () => {
    it("rewrites real call sites", async () => {
      const input = `import { createRequire } from "node:module";
const _require = createRequire(import.meta.url);
export { _require };
`;
      const { output } = await renderChunk(input);
      expect(output).toContain('const _require = createRequire(import.meta.url || "file:///");');
    });

    it("rewrites minified call sites through the renamed import binding", async () => {
      const input = `import{createRequire as e}from"node:module";const r=e(import.meta.url);export{r};`;
      const { output } = await renderChunk(input);
      expect(output).toBe(
        `import{createRequire as e}from"node:module";const r=e(import.meta.url || "file:///");export{r};`
      );
    });

    it("rewrites call sites through a `node:module` namespace import", async () => {
      const input = `import * as m from "node:module";
const a = m.createRequire(import.meta.url);
const b = (0, m.createRequire)(import.meta.url);
export { a, b };
`;
      const { output } = await renderChunk(input);
      expect(output).toContain('const a = m.createRequire(import.meta.url || "file:///");');
      expect(output).toContain('const b = (0, m.createRequire)(import.meta.url || "file:///");');
    });

    it("does not rewrite string data, even after a regex literal", async () => {
      const input = `${REGEX_LITERALS}const kit = { "h3.mjs": "const _require = createRequire(import.meta.url);\\nexport default _require;" };
export { kit, enc, esc, has };
`;
      const { output } = await renderChunk(input);
      expect(output).toBe(input);
    });

    it("does not rewrite template text or comments", async () => {
      const input = `const source = \`const _require = createRequire(import.meta.url);\`;
// createRequire(import.meta.url)
/* createRequire(import.meta.url) */
export { source };
`;
      const { output } = await renderChunk(input);
      expect(output).toBe(input);
    });

    it("still rewrites call sites inside template expressions", async () => {
      const input = "const source = `url=${createRequire(import.meta.url)}`;\n";
      const { output } = await renderChunk(input);
      expect(output).toBe(
        'const source = `url=${createRequire(import.meta.url || "file:///")}`;\n'
      );
    });

    it("rewrites real call sites without touching string data in the same chunk", async () => {
      const input = `${REGEX_LITERALS}const _require = createRequire(import.meta.url);
const kit = { "h3.mjs": "const _require = createRequire(import.meta.url);" };
export { _require, kit, enc, esc, has };
`;
      const { output } = await renderChunk(input);
      expect(output).toContain('const _require = createRequire(import.meta.url || "file:///");');
      expect(output).toContain('"const _require = createRequire(import.meta.url);"');
      expect(parseSync("index.mjs", output).errors).toEqual([]);
    });

    it("is idempotent", async () => {
      const input = `const _require = createRequire(import.meta.url || "file:///");\n`;
      const { output } = await renderChunk(input);
      expect(output).toBe(input);
    });

    it("does not rewrite shadowed or non-node:module createRequire bindings", async () => {
      const input = `import { createRequire as req } from "node:module";
import * as mod from "node:module";
import modDefault from "node:module";
import { createRequire as otherReq } from "./other-module.mjs";
export function shadowedParam(createRequire) {
  return createRequire(import.meta /* base */ .url);
}
export function shadowedImported(req, mod) {
  return [req(import.meta.url), mod.createRequire(import.meta.url)];
}
export const fromOther = otherReq(import.meta.url);
export const real = [
  req(import.meta.url),
  mod["createRequire"](import.meta.url),
  modDefault.createRequire(import.meta.url),
];
`;
      const { output } = await renderChunk(input);
      expect(output).toContain("return createRequire(import.meta /* base */ .url);");
      expect(output).toContain(
        "return [req(import.meta.url), mod.createRequire(import.meta.url)];"
      );
      expect(output).toContain("export const fromOther = otherReq(import.meta.url);");
      expect(output).toContain('req(import.meta.url || "file:///")');
      expect(output).toContain('mod["createRequire"](import.meta.url || "file:///")');
      expect(output).toContain('modDefault.createRequire(import.meta.url || "file:///")');
    });
  });

  describe("new URL", () => {
    it("rewrites new URL with a string literal path", async () => {
      const input = `export const fontUrl = new URL("./font.woff2", import.meta.url).href;\n`;
      const { output } = await renderChunk(input);
      expect(output).toBe(
        `export const fontUrl = new URL("./font.woff2", import.meta.url || "file:///").href;\n`
      );
    });

    it("rewrites new URL with a dynamic path expression", async () => {
      const input = `export const resolveAsset = (path) => new URL(path, import.meta.url);\n`;
      const { output } = await renderChunk(input);
      expect(output).toBe(
        `export const resolveAsset = (path) => new URL(path, import.meta.url || "file:///");\n`
      );
    });

    it("rewrites new globalThis.URL call sites", async () => {
      const input = `export const u = new globalThis.URL("./font.woff2", import.meta.url);\n`;
      const { output } = await renderChunk(input);
      expect(output).toBe(
        `export const u = new globalThis.URL("./font.woff2", import.meta.url || "file:///");\n`
      );
    });

    it("rewrites minified and namespace node:url URL constructors", async () => {
      const input = `import{URL as u}from"node:url";import*as m from"node:url";const a=new u("./a",import.meta.url);const b=new m.URL("./b",import.meta.url);const c=new(0,m.URL)("./c",import.meta.url);export{a,b,c};`;
      const { output } = await renderChunk(input);
      expect(output).toBe(
        `import{URL as u}from"node:url";import*as m from"node:url";const a=new u("./a",import.meta.url || "file:///");const b=new m.URL("./b",import.meta.url || "file:///");const c=new(0,m.URL)("./c",import.meta.url || "file:///");export{a,b,c};`
      );
    });

    it("rewrites default node:url imports as URL receivers without rewriting other default imports", async () => {
      const input = `import url from "node:url";
import { default as url2 } from "node:url";
import other from "./other-url.mjs";
export const a = new url.URL("./a", import.meta.url);
export const b = new url2.URL("./b", import.meta.url);
export const c = new other.URL("./c", import.meta.url);
export function shadowed(url) {
  return new url.URL("./d", import.meta.url);
}
`;
      const { output } = await renderChunk(input);
      expect(output).toContain(
        'export const a = new url.URL("./a", import.meta.url || "file:///");'
      );
      expect(output).toContain(
        'export const b = new url2.URL("./b", import.meta.url || "file:///");'
      );
      expect(output).toContain('export const c = new other.URL("./c", import.meta.url);');
      expect(output).toContain('return new url.URL("./d", import.meta.url);');
    });

    it("rewrites literal computed URL members on recognized receivers only", async () => {
      const input = `import * as m from "node:url";
const key = "URL";
export const a = new globalThis["URL"]("./a", import.meta.url);
export const b = new globalThis[\`URL\`]("./b", import.meta.url);
export const c = new m["URL"]("./c", import.meta.url);
export const d = new globalThis[key]("./d", import.meta.url);
export const e = new m[key]("./e", import.meta.url);
export function shadowed(globalThis, m) {
  return [
    new globalThis["URL"]("./s1", import.meta.url),
    new m["URL"]("./s2", import.meta.url),
  ];
}
`;
      const { output } = await renderChunk(input);
      expect(output).toContain(
        'export const a = new globalThis["URL"]("./a", import.meta.url || "file:///");'
      );
      expect(output).toContain(
        'export const b = new globalThis[`URL`]("./b", import.meta.url || "file:///");'
      );
      expect(output).toContain(
        'export const c = new m["URL"]("./c", import.meta.url || "file:///");'
      );
      expect(output).toContain('export const d = new globalThis[key]("./d", import.meta.url);');
      expect(output).toContain('export const e = new m[key]("./e", import.meta.url);');
      expect(output).toContain('new globalThis["URL"]("./s1", import.meta.url)');
      expect(output).toContain('new m["URL"]("./s2", import.meta.url)');
    });

    it("rewrites import.meta.url containing whitespace or comments", async () => {
      const cases = [
        `export const a = new URL("./a", import.meta /* base */ .url);\n`,
        `export const b = new URL("./b", import.meta\n  .url);\n`,
        `export const c = new URL("./c", import /* m */ .meta // u\n .url);\n`,
      ];
      for (const input of cases) {
        const { output } = await renderChunk(input);
        expect(output).toContain('import.meta.url || "file:///"');
      }
    });

    it("rewrites parenthesized import.meta.url and trailing commas", async () => {
      const input = `const a = new URL("./a", (import.meta.url));
const b = new URL(
  "./b",
  import.meta.url,
);
export { a, b };
`;
      const { output } = await renderChunk(input);
      expect(output).toContain('const a = new URL("./a", import.meta.url || "file:///");');
      expect(output).toContain('  import.meta.url || "file:///",');
    });

    it("does not double-wrap import.meta.url that already has a fallback", async () => {
      const input = `const a = new URL("./a", import.meta.url || "file:///");
const b = new URL("./b", import.meta.url ?? "file:///");
const c = new URL("./c", (import.meta.url || "https://example.com"));
const d = new URL("./d", import.meta.url ? import.meta.url : "file:///");
export { a, b, c, d };
`;
      const { output } = await renderChunk(input);
      expect(output).toBe(input);
    });

    it("does not rewrite unrelated constructors or single-argument new URL", async () => {
      const input = `const a = new CustomURL("./a", import.meta.url);
const b = new customObj.URL("./b", import.meta.url);
const c = new URL(import.meta.url);
export { a, b, c };
`;
      const { output } = await renderChunk(input);
      expect(output).toBe(input);
    });

    it("does not rewrite bare URL shadowed by local declarations", async () => {
      const input = `class URL { constructor(path, base) { this.base = base; } }
export const base = new URL("./x", import.meta.url).base;
export const globalUrl = new globalThis.URL("./y", import.meta.url).href;
`;
      const { output } = await renderChunk(input);
      expect(output).toContain('export const base = new URL("./x", import.meta.url).base;');
      expect(output).toContain(
        'export const globalUrl = new globalThis.URL("./y", import.meta.url || "file:///").href;'
      );
    });

    it("does not rewrite bare URL when node:url namespace is named URL", async () => {
      const input = `import * as URL from "node:url";
export const a = new URL("./a", import.meta.url);
export const b = new URL.URL("./b", import.meta.url);
`;
      const { output } = await renderChunk(input);
      expect(output).toContain('export const a = new URL("./a", import.meta.url);');
      expect(output).toContain(
        'export const b = new URL.URL("./b", import.meta.url || "file:///");'
      );
    });

    it("does not rewrite bare URL shadowed by hoisted or non-node:url imports", async () => {
      const cases = [
        `export const make = () => new URL("./a", import.meta.url);\nclass URL {}\n`,
        `if (globalThis.flag) { var URL = class {}; }\nexport const a = new URL("./a", import.meta.url);\n`,
        `import { URL } from "./custom-url.mjs";\nexport const a = new URL("./a", import.meta.url);\n`,
        `import URL from "./custom-url.mjs";\nexport const a = new URL("./a", import.meta.url);\n`,
        `import { default as URL } from "./custom-url.mjs";\nexport const a = new URL("./a", import.meta.url);\n`,
        `import * as URL from "./custom-url.mjs";\nexport const a = new URL("./a", import.meta.url);\n`,
        `import URL from "node:url";\nexport const a = new URL("./a", import.meta.url);\n`,
        `import { parse as URL } from "node:url";\nexport const a = new URL("./a", import.meta.url);\n`,
        `export default class URL {}\nexport const a = new URL("./a", import.meta.url);\n`,
      ];
      for (const input of cases) {
        const { output } = await renderChunk(input);
        expect(output).toBe(input);
      }
    });

    it("respects nested scope shadowing for URL, node:url bindings, and globalThis", async () => {
      const input = `import { URL as NodeURL } from "node:url";
import * as nodeUrl from "node:url";
export function withParam(URL) {
  return new URL("./param", import.meta.url);
}
export const withDestructuredParam = ({ URL }) => new URL("./destr", import.meta.url);
export const withRenamedKey = ({ URL: local }) => [local, new URL("./key", import.meta.url)];
export function withBlock() {
  {
    const URL = class {};
    new URL("./block", import.meta.url);
  }
  return new URL("./after-block", import.meta.url);
}
export function withCatch() {
  try {
    return new URL("./try", import.meta.url);
  } catch (URL) {
    return new URL("./catch", import.meta.url);
  }
}
export function withForOf(list) {
  for (const URL of list) {
    new URL("./for-of", import.meta.url);
  }
  return new URL("./after-for-of", import.meta.url);
}
export const withNamedFn = function URL() {
  return new URL("./named-fn", import.meta.url);
};
export const withNamedClass = class URL {
  make() {
    return new URL("./named-class", import.meta.url);
  }
};
export function shadowImported(NodeURL, nodeUrl, globalThis) {
  return [
    new NodeURL("./s1", import.meta.url),
    new nodeUrl.URL("./s2", import.meta.url),
    new globalThis.URL("./s3", import.meta.url),
  ];
}
export const unshadowed = [
  new URL("./g1", import.meta.url),
  new NodeURL("./g2", import.meta.url),
  new nodeUrl.URL("./g3", import.meta.url),
  new globalThis.URL("./g4", import.meta.url),
];
`;
      const { output } = await renderChunk(input);
      // Shadowed call sites stay untouched
      expect(output).toContain('new URL("./param", import.meta.url)');
      expect(output).toContain('new URL("./destr", import.meta.url)');
      expect(output).toContain('new URL("./block", import.meta.url)');
      expect(output).toContain('new URL("./catch", import.meta.url)');
      expect(output).toContain('new URL("./for-of", import.meta.url)');
      expect(output).toContain('new URL("./named-fn", import.meta.url)');
      expect(output).toContain('new URL("./named-class", import.meta.url)');
      expect(output).toContain('new NodeURL("./s1", import.meta.url)');
      expect(output).toContain('new nodeUrl.URL("./s2", import.meta.url)');
      expect(output).toContain('new globalThis.URL("./s3", import.meta.url)');
      // Unshadowed call sites are still rewritten
      expect(output).toContain('new URL("./key", import.meta.url || "file:///")');
      expect(output).toContain('new URL("./after-block", import.meta.url || "file:///")');
      expect(output).toContain('new URL("./try", import.meta.url || "file:///")');
      expect(output).toContain('new URL("./after-for-of", import.meta.url || "file:///")');
      expect(output).toContain('new URL("./g1", import.meta.url || "file:///")');
      expect(output).toContain('new NodeURL("./g2", import.meta.url || "file:///")');
      expect(output).toContain('new nodeUrl.URL("./g3", import.meta.url || "file:///")');
      expect(output).toContain('new globalThis.URL("./g4", import.meta.url || "file:///")');
    });

    it("does not rewrite string data, template text, or comments, even after a regex literal", async () => {
      const input = `${REGEX_LITERALS}const kit = { "font.mjs": 'new URL("./font.woff2", import.meta.url)' };
const source = \`new URL("./font.woff2", import.meta.url)\`;
// new URL("./font.woff2", import.meta.url)
/* new URL("./font.woff2", import.meta.url) */
export { kit, source, enc, esc, has };
`;
      const { output } = await renderChunk(input);
      expect(output).toBe(input);
    });

    it("still rewrites new URL inside template expressions", async () => {
      const input = "const source = `url=${new URL('./font.woff2', import.meta.url)}`;\n";
      const { output } = await renderChunk(input);
      expect(output).toBe(
        "const source = `url=${new URL('./font.woff2', import.meta.url || \"file:///\")}`;\n"
      );
    });

    it("coexists with createRequire and string data in the same chunk", async () => {
      const input = `${REGEX_LITERALS}import { createRequire } from "node:module";
const _require = createRequire(import.meta.url);
const fontUrl = new URL("./font.woff2", import.meta.url);
const kit = {
  "h3.mjs": 'createRequire(import.meta.url); new URL("./font.woff2", import.meta.url);',
};
export { _require, fontUrl, kit, enc, esc, has };
`;
      const { output } = await renderChunk(input);
      expect(output).toContain('const _require = createRequire(import.meta.url || "file:///");');
      expect(output).toContain(
        'const fontUrl = new URL("./font.woff2", import.meta.url || "file:///");'
      );
      expect(output).toContain(
        "'createRequire(import.meta.url); new URL(\"./font.woff2\", import.meta.url);'"
      );
      expect(parseSync("index.mjs", output).errors).toEqual([]);
    });
  });

  describe("bare node: imports", () => {
    it("strips real bare node: side-effect imports", async () => {
      const input = `import "node:fs";
export const marker = 1;
`;
      const { output } = await renderChunk(input);
      expect(output).toBe(`
export const marker = 1;
`);
    });

    it("strips minified bare node: side-effect imports", async () => {
      const input = `import"node:buffer";import{Buffer as e}from"node:buffer";export{e};`;
      const { output } = await renderChunk(input);
      expect(output).toBe(`import{Buffer as e}from"node:buffer";export{e};`);
    });

    it("keeps node: imports that have specifiers", async () => {
      const input = `import { readFile } from "node:fs";
export { readFile };
`;
      const { output } = await renderChunk(input);
      expect(output).toBe(input);
    });

    it("does not strip a matching line inside a template literal", async () => {
      // `import "node:fs";` on its own line inside template text is data, not an
      // import declaration (the issue #4526 case).
      const input = 'const source = `foo\nimport "node:fs";\nexport const nitro4526marker = 1;`;\n';
      const { output } = await renderChunk(input);
      expect(output).toBe(input);
      expect(output).toContain('import "node:fs";');
      expect(output).toContain("nitro4526marker");
    });
  });

  it("leaves the chunk untouched and warns when it cannot be parsed", async () => {
    const input = `import "node:fs"; const _require = createRequire(import.meta.url); const broken = (;\n`;
    const { output, warnings } = await renderChunk(input);
    expect(output).toBe(input);
    expect(warnings[0]).toContain("Could not parse");
  });
});
