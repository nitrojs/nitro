import { fileURLToPath, pathToFileURL } from "node:url";
import { rm } from "node:fs/promises";
import { join } from "pathe";
import type { ViteDevServer } from "vite";
import { afterAll, describe, expect, test } from "vitest";

const { createBuilder, createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

// https://github.com/nitrojs/nitro/issues/5150
describe("vite: `unwasm` export condition in service environments", { concurrent: false }, () => {
  const rootDir = fileURLToPath(new URL("./service-wasm-fixture", import.meta.url));
  let server: ViteDevServer | undefined;

  const cleanup = () =>
    Promise.all(
      [".output", "node_modules/.nitro"].map((dir) =>
        rm(join(rootDir, dir), { recursive: true, force: true })
      )
    );

  afterAll(async () => {
    await server?.close();
    await cleanup();
  });

  test("build", async () => {
    await cleanup();
    const builder = await createBuilder({ root: rootDir, logLevel: "warn" });
    await builder.buildApp();

    const entry = pathToFileURL(join(rootDir, ".output/server/index.mjs")).href;
    const { default: app } = await import(entry);
    const get = async (path: string) =>
      (await app.fetch(new Request(`http://localhost${path}`))).json();
    expect(await get("/")).toEqual({ sum: 3, isWasm: false });
    expect(await get("/nitro")).toEqual({ sum: 3, isWasm: true });
  }, 60_000);

  test("dev", async () => {
    server = await createServer({ root: rootDir, logLevel: "warn" });
    await server.listen(0);
    const { port } = server.httpServer!.address() as { port: number };
    const res = await fetch(`http://localhost:${port}/`);
    expect(await res.json()).toEqual({ sum: 3, isWasm: false });
  }, 30_000);
});
