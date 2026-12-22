import { mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "pathe";
import type { NitroConfig } from "nitro/types";
import { build, createNitro, prepare } from "nitro/builder";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const tmpDir = fileURLToPath(new URL(".tmp/virtual-app-cycle", import.meta.url));

const VIRTUAL_APP = /#nitro\/virtual\/app$/;
const RUNTIME_APP = /runtime\/internal\/app\.(ts|mjs)$/;

const files = {
  "value.ts": `export const value = await Promise.resolve("ok");`,
  "plugin.ts": `import { value } from "./value.ts"; export default () => { globalThis.__value = value; };`,
  "route.ts": `import { value } from "./value.ts"; export default () => value;`,
  "middleware.ts": `export default () => {};`,
  "cached.ts": `import { defineCachedFunction } from "nitro/cache";
const cached = defineCachedFunction(() => "ok", { name: "cached" });
export default async () => { await cached(); };`,
};

// Rolldown < 1.5 deadlocks on import cycles that contain a top-level await (exit code 13 in dev)
describe("#nitro/virtual/app import cycle", () => {
  beforeAll(async () => {
    await rm(tmpDir, { recursive: true, force: true });
    for (const [name, code] of Object.entries(files)) {
      await mkdir(dirname(join(tmpDir, name)), { recursive: true });
      await writeFile(join(tmpDir, name), code);
    }
  });

  afterAll(() => rm(tmpDir, { recursive: true, force: true }));

  const route = { route: "/", handler: "./route.ts" };

  const cases: Record<string, NitroConfig> = {
    "method routes": { handlers: [{ ...route, method: "GET" }] },
    "route rules": {
      handlers: [route],
      routeRules: { "/**": { headers: { "x-test": "1" } } },
    },
    "cache route rules": {
      handlers: [route],
      routeRules: { "/**": { cache: { maxAge: 1 } } },
    },
    "routed middleware": {
      handlers: [route, { route: "/x/**", middleware: true, handler: "./middleware.ts" }],
    },
    "middleware using `nitro/cache`": {
      handlers: [route, { route: "/**", middleware: true, handler: "./cached.ts" }],
    },
  };

  it.each(Object.entries(cases))("has none with %s", async (name, config) => {
    const imports = new Map<string, readonly string[]>();
    const nitro = await createNitro({
      rootDir: tmpDir,
      builder: "rolldown",
      preset: "standard",
      output: { dir: join(tmpDir, ".output", name.replace(/\W+/g, "-")) },
      plugins: ["./plugin.ts"],
      ...config,
      rolldownConfig: {
        plugins: [
          {
            name: "test:module-graph",
            buildEnd() {
              for (const id of this.getModuleIds()) {
                imports.set(id, this.getModuleInfo(id)?.importedIds || []);
              }
            },
          },
        ],
      },
    });
    await prepare(nitro);
    await build(nitro);
    await nitro.close();

    const virtualApp = [...imports.keys()].find((id) => VIRTUAL_APP.test(id));
    expect(virtualApp).toBeDefined();
    expect([...imports.keys()].some((id) => RUNTIME_APP.test(id))).toBe(true);

    const reached = new Set([virtualApp!]);
    for (const id of reached) {
      for (const imported of imports.get(id) || []) {
        reached.add(imported);
      }
    }
    expect([...reached].some((id) => id.endsWith("/plugin.ts"))).toBe(true);
    expect([...reached].filter((id) => RUNTIME_APP.test(id))).toEqual([]);
  });
});
