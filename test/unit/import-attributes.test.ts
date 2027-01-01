import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Nitro, NitroConfig } from "nitro/types";
import { createNitro } from "../../src/nitro.ts";
import { getRollupConfig } from "../../src/build/rollup/config.ts";
import { getBundlerConfig } from "../../src/build/vite/bundler.ts";
import type { NitroPluginContext } from "../../src/build/vite/types.ts";
import { baseBuildConfig } from "../../src/build/config.ts";
import { importAttributes } from "../../src/build/plugins/import-attributes.ts";

const parsed = vi.hoisted(() => [] as string[]);
vi.mock("../../src/utils/oxc.ts", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../../src/utils/oxc.ts")>();
  return {
    ...mod,
    importOXC: async (...args: Parameters<typeof mod.importOXC>) => {
      const oxc = await mod.importOXC(...args);
      return {
        ...oxc,
        parseSync: (filename: string, code: string) => {
          parsed.push(code);
          return oxc.parseSync(filename, code);
        },
      };
    },
  };
});

type TransformHook = {
  filter: { code: RegExp };
  handler: (this: unknown, code: string, id: string) => { code: string; map?: string } | undefined;
};

const nitroFor = (config?: NitroConfig) =>
  createNitro({
    rootDir: mkdtempSync(join(tmpdir(), "nitro-import-attributes-")),
    compatibilityDate: "latest",
    ...config,
  });

const transformHookOf = async (nitro: Nitro) =>
  (await importAttributes(nitro, await baseBuildConfig(nitro)))
    .transform as unknown as TransformHook;

const transformHook = async (config?: NitroConfig) => transformHookOf(await nitroFor(config));

const viteRollupOutput = async (config?: NitroConfig) => {
  const nitro = await nitroFor(config);
  const { rollupConfig } = await getBundlerConfig({
    nitro,
    _isRolldown: false,
  } as unknown as NitroPluginContext);
  return rollupConfig!.output!;
};

describe("import attributes transform", () => {
  it("rewrites typed imports of any syntax", async () => {
    const { filter, handler } = await transformHook();
    const typedImports = [
      `import bin from "./a.bin" with { type: "bytes" };`,
      `import txt from "./a.txt" with {type:'text'};`,
      `import txt from "./a.txt" with { "type": "text" };`,
      `import txt from "./a.txt" with { lang: "sql", type: "text" };`,
      `import txt from "./a.txt" with {\n  type: "text"\n};`,
      `import txt from "./a.txt" with { /* } */ type: "text" };`,
      `import txt from "./a.txt" with /* { */ { type: "text" };`,
      `import txt from "./a.txt" with // {\n{ type: "text" };`,
      ...["\r", "\u2028", "\u2029"].map(
        (eol) => `await import("./a.txt", { with // {${eol}: { type: "text" } });`
      ),
      `import txt from "./a.txt" with { lang: ";", type: "text" };`,
      `import txt from "./a.txt" with {${" ".repeat(300)}type: "text" };`,
      `import txt from "./a.txt" assert { type: "text" };`,
      `export { default } from "./a.txt" with { type: "text" };`,
      `export * from "./a.txt" with { type: "bytes" };`,
      `await import("./a.txt", { with: { type: "text" } });`,
      `await import("./a.txt", { "with" /* : */ : { "type": "bytes" } });`,
      `await import("./a.txt", { "w\\u0069th": { type: "text" } });`,
      `const label = "with //"; await import("./a.txt", { with: { type: "text" } });`,
      `const label = "with /*";\nawait import("./a.txt", { with // a\n: { type: "text" } }); /*\n*/ // b\n;`,
    ];
    for (const code of typedImports) {
      expect(filter.code.test(code), code).toBe(true);
      expect(handler.call({}, code, "/src/index.ts")?.code, code).toMatch(/"(text|bytes):\.\/a\./);
    }
  });

  it("does not parse modules without an attributes clause", async () => {
    const { handler } = await transformHook();
    const untypedCode = [
      `const input = { type: "text", placeholder: "Search" };`,
      `h("input", { type: 'text' });`,
      `const button = { withIcon: true, type: "text" };`,
      `const button = { with: true, type: "text" }; // {`,
    ];
    parsed.length = 0;
    for (const code of untypedCode) {
      expect(handler.call({}, code, "/src/index.ts"), code).toBeUndefined();
    }
    handler.call({}, `import txt from "./a.txt" with { type: "text" };`, "/src/index.ts");
    expect(parsed).toHaveLength(1);
  });

  it("returns a source map only when source maps are enabled", async () => {
    const code = `import txt from "./a.txt" with { type: "text" };`;
    const ctx = { warn: () => {} };
    const withoutMap = (await transformHook({ sourcemap: false })).handler.call(
      ctx,
      code,
      "/src/index.ts"
    );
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

  it("returns a source map when a `build:config` hook enables source maps", async () => {
    const nitro = await nitroFor();
    const { handler } = await transformHookOf(nitro);
    await nitro.hooks.callHook("build:config", nitro, {
      builder: "rolldown",
      rolldown: { output: { sourcemap: true } },
    });
    const code = `import txt from "./a.txt" with { type: "text" };`;
    expect(handler.call({}, code, "/src/index.ts")?.map).toBeDefined();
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
