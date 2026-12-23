import { fileURLToPath, pathToFileURL } from "node:url";
import { rm } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { join } from "pathe";
import type { ViteDevServer } from "vite";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

const { createBuilder, createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

const nitroResult = { sum: 3, isWasm: true, sumWithImports: 13 };
const serviceResult = { ...nitroResult, urlType: "string" };

// https://github.com/nitrojs/nitro/issues/5150
describe("vite: wasm in service environments", { concurrent: false }, () => {
  const rootDir = fileURLToPath(new URL("./service-wasm-fixture", import.meta.url));
  let server: ViteDevServer | undefined;

  const cleanup = () =>
    Promise.all(
      [".output", ".wrangler", "node_modules/.nitro"].map((dir) =>
        rm(join(rootDir, dir), { recursive: true, force: true })
      )
    );

  // Each build has its own output directory: Node.js caches imported chunks by path
  async function build(name: string, preset: string) {
    vi.stubEnv("NITRO_PRESET", preset);
    vi.stubEnv("TEST_OUTPUT_DIR", `.output/${name}`);
    const builder = await createBuilder({ root: rootDir, logLevel: "warn" });
    await builder.buildApp();
    return join(rootDir, ".output", name, "server/index.mjs");
  }

  async function importServer(entry: string) {
    const { default: app } = await import(pathToFileURL(entry).href);
    return async (path: string) => (await app.fetch(new Request(`http://localhost${path}`))).json();
  }

  beforeAll(cleanup);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await server?.close();
    await cleanup();
  });

  test("build (standard)", async () => {
    const get = await importServer(await build("standard", "standard"));
    expect(await get("/")).toEqual(serviceResult);
    expect(await get("/nitro")).toEqual(nitroResult);
  }, 60_000);

  test("build (cloudflare-module)", async () => {
    const mf = new Miniflare({
      modules: true,
      scriptPath: await build("cloudflare", "cloudflare-module"),
      modulesRules: [{ type: "CompiledWasm", include: ["**/*.wasm"] }],
      compatibilityDate: "2026-07-01",
      compatibilityFlags: ["nodejs_compat"],
    });
    try {
      const get = async (path: string) =>
        (await mf.dispatchFetch(`http://localhost${path}`)).json();
      expect(await get("/")).toEqual(serviceResult);
      expect(await get("/nitro")).toEqual(nitroResult);
    } finally {
      await mf.dispose();
    }
  }, 60_000);

  test("build (`wasm: false`)", async () => {
    vi.stubEnv("TEST_DISABLE_WASM", "1");
    const get = await importServer(await build("no-wasm", "standard"));
    expect(await get("/")).toEqual({ ...serviceResult, isWasm: false });
  }, 60_000);

  test("dev", async () => {
    server = await createServer({ root: rootDir, logLevel: "warn" });
    await server.listen(0);
    const { port } = server.httpServer!.address() as { port: number };
    const res = await fetch(`http://localhost:${port}/`);
    expect(await res.json()).toEqual(serviceResult);
  }, 30_000);
});
