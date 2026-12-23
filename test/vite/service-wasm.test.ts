import { fileURLToPath, pathToFileURL } from "node:url";
import { readFile, rm, writeFile } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { join } from "pathe";
import { isWindows } from "std-env";
import { build as buildNitro, createDevServer, createNitro, prepare } from "nitro/builder";
import type { NitroConfig } from "nitro/types";
import type { ViteDevServer } from "vite";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

const { createBuilder, createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

const nitroResult = { sum: 3, isWasm: true, sumWithImports: 13 };
const serviceResult = { ...nitroResult, urlType: "string" };
const ownResult = { add: 4, module: 4 };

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

  afterEach(async () => {
    vi.unstubAllEnvs();
    await server?.close();
    server = undefined;
  });

  afterAll(cleanup);

  test("build (standard)", async () => {
    const get = await importServer(await build("standard", "standard"));
    expect(await get("/")).toEqual(serviceResult);
    expect(await get("/nitro")).toEqual(nitroResult);
    expect(await get("/own")).toEqual(ownResult);
    expect(await get("/own-service")).toEqual(ownResult);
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
      expect(await get("/own")).toEqual(ownResult);
      expect(await get("/own-service")).toEqual(ownResult);
    } finally {
      await mf.dispose();
    }
  }, 60_000);

  test("build (`wasm: false`)", async () => {
    vi.stubEnv("TEST_DISABLE_WASM", "1");
    const get = await importServer(await build("no-wasm", "standard"));
    expect(await get("/")).toEqual({ ...serviceResult, isWasm: false });
  }, 60_000);

  async function startViteDev(preset?: string) {
    if (preset) {
      vi.stubEnv("NITRO_PRESET", preset);
    }
    server = await createServer({ root: rootDir, logLevel: "warn" });
    await server.listen(0);
    const { port } = server.httpServer!.address() as { port: number };
    return (path: string) => getJSON(fetch(`http://localhost:${port}${path}`));
  }

  // Change the exported `add` into a subtraction (`i32.add` to `i32.sub`)
  async function editOwnWasm(run: () => Promise<void>) {
    const file = join(rootDir, "own.wasm");
    const original = await readFile(file);
    const edited = Buffer.from(original);
    edited[edited.lastIndexOf(0x6a)] = 0x6b;
    await writeFile(file, edited);
    try {
      await run();
    } finally {
      await writeFile(file, original);
    }
  }

  test("dev", async () => {
    const get = await startViteDev();
    expect(await get("/")).toEqual(serviceResult);
    expect(await get("/own-service")).toEqual(ownResult);
  }, 30_000);

  // workerd only runs wasm loaded as a module, never compiled from bytes
  test("dev (cloudflare-module)", async () => {
    const get = await startViteDev("cloudflare-module");
    expect(await get("/")).toEqual(serviceResult);
    expect(await get("/nitro")).toEqual(nitroResult);
    expect(await get("/own")).toEqual(ownResult);
    expect(await get("/own-service")).toEqual(ownResult);
    await editOwnWasm(async () => {
      for (const path of ["/own", "/own-service"]) {
        await vi.waitFor(async () => expect(await get(path)).toEqual({ add: 2, module: 2 }), {
          timeout: 10_000,
          interval: 200,
        });
      }
    });
  }, 60_000);

  // `builder: "vite"` has its own dev server
  const builders = [
    process.env.NITRO_BUILDER === "vite" ? "rolldown" : process.env.NITRO_BUILDER || "rolldown",
    false,
  ] as NitroConfig["builder"][];

  test.each(builders)(
    "nitro dev (cloudflare-module, builder: %s)",
    async (builder) => {
      // TODO: rspack on Windows (https://github.com/nitrojs/nitro/issues/4948)
      if (isWindows && builder === "rspack") {
        return;
      }
      const nitro = await createNitro({
        rootDir,
        serverDir: "./",
        dev: true,
        preset: "cloudflare-module",
        builder,
      });
      try {
        const devServer = createDevServer(nitro);
        await prepare(nitro);
        const ready = new Promise<void>((resolve) => {
          nitro.hooks.hook("dev:reload", () => resolve());
        });
        await buildNitro(nitro);
        await ready;
        const get = (path: string) =>
          getJSON(devServer.fetch(new Request(`http://localhost${path}`)));
        expect(await get("/nitro")).toEqual(nitroResult);
        expect(await get("/own")).toEqual(ownResult);
        await editOwnWasm(() =>
          vi.waitFor(async () => expect(await get("/own")).toEqual({ add: 2, module: 2 }), {
            timeout: 10_000,
            interval: 200,
          })
        );
      } finally {
        await nitro.close();
      }
    },
    60_000
  );
});

async function getJSON(response: Response | Promise<Response>) {
  const text = await (await response).text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
