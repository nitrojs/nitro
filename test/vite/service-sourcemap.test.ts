import { fileURLToPath } from "node:url";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";
import { nitro } from "../../src/vite.ts";

const { createBuilder } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

const rootDir = fileURLToPath(new URL("./service-sourcemap-fixture", import.meta.url));

// https://github.com/nitrojs/nitro/issues/5262
describe("vite: service source maps", () => {
  const cleanup = () =>
    Promise.all(
      [".output", "node_modules"].map((dir) =>
        rm(join(rootDir, dir), { recursive: true, force: true })
      )
    );

  afterAll(cleanup);

  it("maps the server output back to the service sources", async () => {
    await cleanup();
    const cwd = process.cwd();
    process.chdir(rootDir);
    try {
      const builder = await createBuilder({
        root: rootDir,
        configFile: false,
        logLevel: "warn",
        environments: { ssr: { build: { rollupOptions: { input: "./entry-server.ts" } } } },
        plugins: [nitro({ preset: "standard", sourcemap: true })],
      });
      await builder.buildApp();
    } finally {
      process.chdir(cwd);
    }

    const serverDir = join(rootDir, ".output/server");
    const files = await readdir(serverDir, { recursive: true });
    const maps = await Promise.all(
      files
        .filter((file) => file.endsWith(".map"))
        .map(async (file) => JSON.parse(await readFile(join(serverDir, file), "utf8")))
    );
    const map = maps.find((m) => m.sources.some((s: string) => s.endsWith("entry-server.ts")));
    expect(map).toBeDefined();
    expect(map.mappings).not.toBe("");
  }, 60_000);
});
