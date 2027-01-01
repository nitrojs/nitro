import type { Nitro } from "nitro/types";
import { describe, expect, it, vi } from "vitest";
import type { TransformPluginContext } from "rollup";
import { routeMeta } from "../../src/build/plugins/route-meta.ts";

describe("route metadata in CommonJS route modules", () => {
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
  it("loads CommonJS source as an ESM virtual metadata module", async () => {
    const id = `\0nitro:route-meta:${process.cwd()}/test/fixture/server/routes/api/route-meta/commonjs.get.cjs?meta.mjs`;
    const nitro = {
      options: { rootDir: process.cwd() },
      logger: { warn: vi.fn() },
    } as unknown as Nitro;
    const plugin = await routeMeta(nitro);
    const context = { warn: vi.fn() } as unknown as TransformPluginContext;
    const code = await plugin.load.handler.call(context, id);
    const result = plugin.transform.handler.call(context, code!, id);

    expect(JSON.parse(result.code.slice("export default ".length, -1))).toEqual({
      source: "cjs",
      custom: { nested: { answer: 42 } },
    });
    expect(result.moduleType).toBe("js");
  });
});
