import { fileURLToPath } from "node:url";
import { mkdir, readFile, rm } from "node:fs/promises";
import { readBuildOutput } from "@cloudflare/build-output-utils";
import { join } from "pathe";
import { isBun } from "std-env";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, createNitro, prepare } from "nitro/builder";

const { createBuilder } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

// `@cloudflare/config` does not load `cloudflare.config.ts` on Bun
describe.skipIf(isBun)("vite:cloudflare preset (detected from `cloudflare.config.ts`)", () => {
  const rootDir = fileURLToPath(new URL("./cloudflare-preset-fixture", import.meta.url));
  const outputDir = join(rootDir, ".cloudflare/output/v1");

  const readJSON = (path: string) =>
    readFile(join(outputDir, path), "utf8").then((r) => JSON.parse(r));

  // A stale version (written by pre-release tools), that `cf` rejects next to `v1`
  beforeAll(async () => {
    await mkdir(join(rootDir, ".cloudflare/output/v0"), { recursive: true });
  });

  afterAll(async () => {
    await rm(join(rootDir, ".cloudflare"), { recursive: true, force: true });
  });

  it.each([
    { mode: undefined, expected: "production" },
    { mode: "staging", expected: "staging" },
  ])(
    "records the build mode (mode: $mode)",
    async ({ mode, expected }) => {
      const builder = await createBuilder({
        root: rootDir,
        logLevel: "warn",
        mode,
        nitro: { vite: { path: import.meta.resolve(process.env.NITRO_VITE_PKG || "vite") } },
      });
      await builder.buildApp();

      expect(await readJSON("config.json")).toEqual({
        producer: { name: "nitro", version: expect.any(String) },
        settings: { accountId: "0123456789abcdef0123456789abcdef" },
        buildContext: { isPreview: false, mode: expected },
      });
      const worker = await readJSON("workers/default/worker.config.json");
      expect(worker.name).toBe(`app-${expected}`);
      expect(worker.env).toEqual({ ASSETS: { type: "assets" } });
      expect(worker.manifest).toMatchObject({
        type: "complete",
        mainModule: "index.mjs",
        modules: { "index.mjs": { type: "esm" } },
      });
      expect(worker.exports).toEqual({
        AppContainer: { type: "durable-object", storage: "sqlite", container: "app-container" },
      });
      expect(await readJSON("containers/app-container/container.config.json")).toEqual({
        name: "app-container",
        image: { reference: "docker.io/library/nginx:1.27" },
      });
      // The reader of `cf`: rejects another version, unknown fields and symlinks
      const output = await readBuildOutput(rootDir);
      expect(Object.keys(output.workers)).toEqual(["default"]);
      expect(output.containers.map((container) => container.config.name)).toEqual([
        "app-container",
      ]);
    },
    60_000
  );

  it("records the environment name as the mode with `nitro build`", async () => {
    const nitro = await createNitro(
      {
        rootDir,
        dev: false,
        builder: "vite",
        vite: { path: import.meta.resolve(process.env.NITRO_VITE_PKG || "vite") },
      },
      { c12: { envName: "staging" } }
    );
    await prepare(nitro);
    await build(nitro);
    await nitro.close();

    expect(await readJSON("config.json")).toMatchObject({
      buildContext: { isPreview: false, mode: "staging" },
    });
    expect((await readJSON("workers/default/worker.config.json")).name).toBe("app-staging");
  }, 60_000);
});
