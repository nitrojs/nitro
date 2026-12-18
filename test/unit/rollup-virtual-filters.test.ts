import type { Plugin } from "rollup";
import { rollup } from "rollup";
import { describe, expect, it } from "vitest";
import { virtualFilters } from "../../src/build/rollup/_virtual-filters.ts";

async function build(files: Record<string, string>, plugin: Plugin) {
  const bundle = await rollup({
    input: "entry.js",
    plugins: [
      virtualFilters(plugin),
      {
        name: "files",
        resolveId: (id) => (id in files ? id : undefined),
        load: (id, options) => files[options?.rawId ?? id],
      },
    ],
  });
  const { output } = await bundle.generate({});
  return output[0].code;
}

describe("rollup: virtual module filters", () => {
  it("matches `\\0` ids in `resolveId`, `load` and `transform` filters", async () => {
    const code = await build(
      { "entry.js": `import "virtual:a"; import "\\0virtual:b";` },
      {
        name: "virtual",
        resolveId: {
          filter: { id: /^\0?virtual:/ },
          handler: (id) => (id.startsWith("\0") ? id : `\0${id}`),
        },
        load: { filter: { id: /^\0virtual:/ }, handler: (id) => `console.log("${id.slice(-1)}")` },
        transform: {
          filter: { id: /^\0virtual:/, code: `"a"` },
          handler: (code) => code.replace("log", "info"),
        },
      }
    );
    expect(code).toContain(`console.info("a")`);
    expect(code).toContain(`console.log("b")`);
  });

  it("skips ids not matching the filter", async () => {
    const ids: string[] = [];
    await build(
      { "entry.js": `import "a.js"; import "b.js";`, "a.js": "a()", "b.js": "b()" },
      {
        name: "test",
        transform: {
          filter: { id: { include: /\.js$/, exclude: /^b/ } },
          handler: (_code, id) => void ids.push(id),
        },
      }
    );
    expect(ids).toEqual(["entry.js", "a.js"]);
  });

  it("matches ids without the import attributes", async () => {
    const code = await build(
      {
        "entry.js": `import data from "data.json" with { type: "json" }; console.log(data);`,
        "data.json": `{"a":1}`,
      },
      {
        name: "test",
        transform: {
          filter: { id: /\.json$/ },
          handler: (code) => `export default ${code}`,
        },
      }
    );
    expect(code).toMatch(/a:\s*1|"a":\s*1/);
  });

  it("keeps plugins without `id` filters", () => {
    const plugin: Plugin = {
      name: "test",
      load: () => null,
      transform: { filter: { code: "a" }, handler: () => null },
    };
    expect(virtualFilters(plugin)).toBe(plugin);
  });
});
