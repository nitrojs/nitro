import type { Nitro } from "nitro/types";
import { describe, expect, it, vi } from "vitest";
import type { TransformPluginContext } from "rollup";
import { rollup } from "rollup";
import commonjs from "@rollup/plugin-commonjs";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import { virtualFilters } from "../../src/build/rollup/_virtual-filters.ts";
import { routeMeta } from "../../src/build/plugins/route-meta.ts";

describe("route metadata in CommonJS route modules", () => {
  it("preserves negative numeric literals in static metadata", async () => {
    const nitro = {
      options: { rootDir: process.cwd() },
      logger: { warn: vi.fn() },
    } as unknown as Nitro;
    const plugin = await routeMeta(nitro);
    const context = { warn: vi.fn() } as unknown as TransformPluginContext;
    const result = plugin.transform.handler.call(
      context,
      `defineRouteMeta({ source: "numeric", custom: { amount: -1.75 } });`,
      "\0nitro:route-meta:/app/route.ts?meta"
    );

    expect(JSON.parse(result.code.slice("export default ".length, -1))).toEqual({
      source: "numeric",
      custom: { amount: -1.75 },
    });
  });
  it.each([
    [
      "cjs",
      [
        `const { defineRouteMeta } = require("nitro");`,
        `defineRouteMeta({ source: "cjs", custom: { nested: { answer: 42 } } });`,
        `module.exports = () => "ok";`,
      ],
    ],
    [
      "cts",
      [
        `const { defineRouteMeta } = require("nitro");`,
        `defineRouteMeta({ source: "cts", custom: { nested: { answer: 43 } } });`,
        `module.exports = (): string => "ok";`,
      ],
    ],
  ])("extracts nested static metadata from .%s routes", async (extension, lines) => {
    const nitro = {
      options: { rootDir: process.cwd() },
      logger: { warn: vi.fn() },
    } as unknown as Nitro;
    const plugin = await routeMeta(nitro);
    const warn: TransformPluginContext["warn"] = vi.fn();
    const context = { warn } as unknown as TransformPluginContext;
    const result = plugin.transform.handler.call(
      context,
      lines.join("\n"),
      `\0nitro:route-meta:/app/route.${extension}.mjs`
    );

    expect(JSON.parse(result.code.slice("export default ".length, -1))).toEqual({
      source: extension,
      custom: { nested: { answer: extension === "cjs" ? 42 : 43 } },
    });
  });
  it.each(["cjs", "cts"])(
    "loads .%s source as an ESM virtual metadata module",
    async (extension) => {
      const route = extension === "cjs" ? "commonjs" : "typescript-commonjs";
      const fixture =
        extension === "cjs"
          ? `test/fixture/server/routes/api/route-meta/${route}.get.${extension}`
          : `test/unit/fixture/route-meta/${route}.get.${extension}`;
      const id = `\0nitro:route-meta:${process.cwd()}/${fixture}.mjs`;
      const nitro = {
        options: { rootDir: process.cwd() },
        logger: { warn: vi.fn() },
      } as unknown as Nitro;
      const plugin = await routeMeta(nitro);
      const context = { warn: vi.fn() } as unknown as TransformPluginContext;
      const code = await plugin.load.handler.call(context, id);
      const result = plugin.transform.handler.call(context, code!, id);

      expect(JSON.parse(result.code.slice("export default ".length, -1))).toMatchObject({
        source: extension,
        custom: { nested: { answer: extension === "cjs" ? 42 : 43 } },
      });
      expect(result.moduleType).toBe("js");
    }
  );

  it("resolves metadata through Rollup's CommonJS import facade", async () => {
    const source = `${process.cwd()}/test/fixture/server/routes/api/route-meta/commonjs.get.cjs`;
    const input = "\0route-meta-test-entry.mjs";
    const nitro = {
      options: { rootDir: process.cwd() },
      logger: { warn: vi.fn() },
    } as unknown as Nitro;
    const build = await rollup({
      input: "route-meta-test-entry.mjs",
      plugins: [
        {
          name: "route-meta-test-entry",
          resolveId(id) {
            if (id === "route-meta-test-entry.mjs") return input;
          },
          load(id) {
            if (id === input) {
              return `export { default } from ${JSON.stringify(`${source}?meta`)};`;
            }
          },
        },
        virtualFilters(await routeMeta(nitro)),
        nodeResolve(),
        (commonjs as unknown as typeof commonjs.default)(),
      ],
    });
    const { output } = await build.generate({ format: "esm" });
    await build.close();

    const { default: meta } = await import(
      `data:text/javascript,${encodeURIComponent(output[0].code)}`
    );
    expect(meta).toEqual({ source: "cjs", custom: { nested: { answer: 42 } } });
    expect(output[0].code).not.toContain("getDefaultExportFromCjs");
  });
});
