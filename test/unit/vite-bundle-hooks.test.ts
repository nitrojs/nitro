import { describe, expect, it } from "vitest";
import type { Plugin as VitePlugin } from "vite";
import { nitro } from "../../src/build/vite/plugin.ts";

const environments = {
  client: { name: "client", config: { consumer: "client" } },
  ssr: { name: "ssr", config: { consumer: "server" } },
  nitro: { name: "nitro", config: { consumer: "server" } },
};

const isApplied = (plugin: VitePlugin, env: unknown) =>
  !plugin.applyToEnvironment || !!(plugin.applyToEnvironment as (env: unknown) => boolean)(env);

const appliedEnvironments = (name: string) => {
  const plugin = nitro().find((p) => p.name === name) as VitePlugin;
  return Object.values(environments)
    .filter((env) => isApplied(plugin, env))
    .map((env) => env.name);
};

describe("vite plugin bundle hooks", () => {
  it("run in the environments built before nitro", () => {
    expect(appliedEnvironments("nitro:service-entry")).toEqual(["ssr"]);
    expect(appliedEnvironments("nitro:assets-import:bundles")).toEqual(["client", "ssr"]);
    expect(appliedEnvironments("nitro:assets-immutable")).toEqual(["client", "ssr"]);
  });

  it("do not run on every chunk of the nitro environment", () => {
    const plugins = (nitro() as VitePlugin[]).filter((p) => isApplied(p, environments.nitro));
    expect(plugins.filter((p) => p.generateBundle || p.writeBundle).map((p) => p.name)).toEqual([]);
    for (const plugin of plugins.filter((p) => p.renderChunk)) {
      expect((plugin.renderChunk as { filter?: { code?: unknown } }).filter?.code).toBeTruthy();
    }
  });
});
