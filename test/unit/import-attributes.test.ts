import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NitroConfig } from "nitro/types";
import { createNitro } from "../../src/nitro.ts";
import { getRollupConfig } from "../../src/build/rollup/config.ts";
import { getBundlerConfig } from "../../src/build/vite/bundler.ts";
import type { NitroPluginContext } from "../../src/build/vite/types.ts";
import { importAttributes } from "../../src/build/plugins/import-attributes.ts";

type TransformHook = {
  filter: { code: RegExp };
  handler: (this: unknown, code: string, id: string) => { code: string; map?: string } | undefined;
};

const transformHook = async (config?: NitroConfig) =>
  (await importAttributes(await nitroFor(config))).transform as unknown as TransformHook;

const nitroFor = (config?: NitroConfig) =>
  createNitro({
    rootDir: mkdtempSync(join(tmpdir(), "nitro-import-attributes-")),
    compatibilityDate: "latest",
    ...config,
  });

const viteRollupOutput = async (config?: NitroConfig) => {
  const nitro = await nitroFor(config);
  const { rollupConfig } = await getBundlerConfig({
    nitro,
    _isRolldown: false,
  } as unknown as NitroPluginContext);
  return rollupConfig!.output!;
};

describe("import attributes transform", () => {
  it("filters modules by the syntax of typed imports", async () => {
    const { filter } = await transformHook();
    const typedImports = [
      `import bin from "./a.bin" with { type: "bytes" };`,
      `import txt from "./a.txt" with {type:'text'};`,
      `import txt from "./a.txt" with { "type": "text" };`,
      `import txt from "./a.txt" with { lang: "sql", type: "text" };`,
      `import txt from "./a.txt" with {\n  type: "text"\n};`,
      `import txt from "./a.txt" with { /* } */ type: "text" };`,
      `import txt from "./a.txt" with /* { */ { type: "text" };`,
      `export { default } from "./a.txt" with { type: "text" };`,
      `export * from "./a.txt" with { type: "bytes" };`,
      `await import("./a.txt", { with: { type: "text" } });`,
      `await import("./a.txt", { "with": { "type": "bytes" } });`,
    ];
    for (const code of typedImports) {
      expect(filter.code.test(code), code).toBe(true);
    }
    const untypedCode = [
      `const input = { type: "text", placeholder: "Search" };`,
      `export default { props: { type: { type: String, default: "text" } } };`,
      `h("input", { type: 'text' });`,
      `const button = { withIcon: true, type: "text" };`,
      `import data from "./a.json" with { type: "json" };`,
    ];
    for (const code of untypedCode) {
      expect(filter.code.test(code), code).toBe(false);
    }
  });

  it("returns a source map only when source maps are enabled", async () => {
    const code = `import txt from "./a.txt" with { type: "text" };`;
    const ctx = { warn: () => {} };
    const withoutMap = (await transformHook()).handler.call(ctx, code, "/src/index.ts");
    expect(withoutMap?.code).toContain('"text:./a.txt"');
    expect(withoutMap?.map).toBeUndefined();

    const withMap = (await transformHook({ sourcemap: true })).handler.call(
      ctx,
      code,
      "/src/index.ts"
    );
    expect(withMap?.code).toBe(withoutMap?.code);
    expect(JSON.parse(withMap!.map!).mappings).not.toBe("");
  });
});

// Rollup 4 defaults to `assert`, which Node.js removed in v22.
describe("import attributes", () => {
  it("emits external imports with the `with` key", async () => {
    const { output } = await getRollupConfig(await nitroFor());
    expect((output as { importAttributesKey?: string }).importAttributesKey).toBe("with");
  });

  it("uses the same key in the vite builder's rollup output", async () => {
    expect((await viteRollupOutput()).importAttributesKey).toBe("with");
  });

  it("keeps an explicit key from user config", async () => {
    const userConfig: NitroConfig = {
      rollupConfig: { output: { importAttributesKey: "assert" } },
    };
    const { output } = await getRollupConfig(await nitroFor(userConfig));
    expect((output as { importAttributesKey?: string }).importAttributesKey).toBe("assert");
    expect((await viteRollupOutput(userConfig)).importAttributesKey).toBe("assert");
  });
});
