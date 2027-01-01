import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";
import { build, createNitro, prepare } from "../../src/builder.ts";
import { getRolldownConfig } from "../../src/build/rolldown/config.ts";

const requestedBuilder = process.env.NITRO_BUILDER;
const builder = requestedBuilder === "rollup" ? "rollup" : "rolldown";
const fixtureDir = fileURLToPath(new URL("./fixtures/native-assets/", import.meta.url));
const tmpDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tmpDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.skipIf(requestedBuilder && !["rollup", "rolldown"].includes(requestedBuilder))(
  "experimental Rolldown native asset URLs",
  () => {
    it("opts into native handling while preserving the default plugin", async () => {
      const rootDir = await temporaryDir("config");
      const native = await createNitro({
        rootDir,
        builder: "rolldown",
        experimental: { rolldownNativeAssetUrls: true },
        logLevel: 0,
      });
      const legacy = await createNitro({ rootDir, builder: "rolldown", logLevel: 0 });
      try {
        const nativeConfig = await getRolldownConfig(native);
        const legacyConfig = await getRolldownConfig(legacy);
        expect(nativeConfig.experimental?.resolveNewUrlToAsset).toBe(true);
        expect(nativeConfig.plugins).not.toContainEqual(
          expect.objectContaining({ name: "nitro:asset-urls" })
        );
        expect(legacyConfig.plugins).toContainEqual(
          expect.objectContaining({ name: "nitro:asset-urls" })
        );
        expect(legacyConfig.experimental?.resolveNewUrlToAsset).not.toBe(true);
      } finally {
        await Promise.all([native.close(), legacy.close()]);
      }
    });

    it.skipIf(builder !== "rolldown")("does not emit native assets without Node.js", async () => {
      const outputDir = await temporaryDir("non-node");
      const nitro = await createNitro({
        rootDir: fixtureDir,
        builder: "rolldown",
        preset: "standard",
        node: false,
        buildDir: join(outputDir, ".build"),
        output: { dir: outputDir },
        experimental: { rolldownNativeAssetUrls: true },
        logLevel: 0,
      });
      let config;
      try {
        config = await getRolldownConfig(nitro);
        await prepare(nitro);
        await build(nitro);
      } finally {
        await nitro.close();
      }
      const serverDir = nitro.options.output.serverDir;
      const files = (await readdir(serverDir, { recursive: true })).map((file) =>
        file.replaceAll("\\", "/")
      );
      const code = await Promise.all(
        files
          .filter((file) => file.endsWith(".mjs"))
          .map((file) => readFile(join(serverDir, file), "utf8"))
      );
      expect(config?.experimental?.resolveNewUrlToAsset).not.toBe(true);
      expect(config?.plugins).not.toContainEqual(
        expect.objectContaining({ name: "nitro:asset-urls" })
      );
      expect(files.some((file) => file.startsWith("assets/"))).toBe(false);
      expect(code.join("\n")).not.toContain('"assets/data-');
    });

    it(`emits real production assets with ${builder}`, async () => {
      const { serverDir, response } = await buildFixture();
      const payload = await response.json();
      const expectedNames = {
        text: "space file-D70gNw0C.txt",
        svg: "icon-DryJMS2J.svg",
        json: "data-DLgOuVZu.json",
      };

      expect(payload.contents).toEqual({
        text: "space",
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1z"/></svg>',
        json: { ok: true },
        wasm: [0, 97, 115, 109, 1, 0, 0, 0],
      });
      for (const [key, name] of Object.entries(expectedNames)) {
        expect(payload.urls[key]).toBe(pathToFileURL(join(serverDir, "assets", name)).href);
      }
      expect(payload.urls.wasm).toMatch(
        new RegExp(
          `${escapeRegExp(pathToFileURL(join(serverDir, "assets")).href)}/module-[^/]+\\.wasm$`
        )
      );
      expect(new URL(payload.urls.search).search).toBe("?v=1");
      expect(new URL(payload.urls.hash).hash).toBe("#frag");
      expect(payload.urls.search).toBe(
        builder === "rolldown"
          ? `${pathToFileURL(join(serverDir, "assets", "a-CFNFVc4J.txt")).href}?v=1`
          : `${pathToFileURL(join(serverDir, "assets", "a.txt")).href}?v=1`
      );

      const code = await readFile(join(serverDir, "index.mjs"), "utf8");
      expect(code).not.toContain("base64,");
      expect(code).not.toContain('"/base/assets/');
      const files = (await readdir(serverDir, { recursive: true })).map((file) =>
        file.replaceAll("\\", "/")
      );
      expect(files.filter((file) => file.startsWith("assets/a-"))).toHaveLength(
        builder === "rolldown" ? 1 : 0
      );
    });

    it.skipIf(builder !== "rolldown")("emits the same URL format in development", async () => {
      const { serverDir, response } = await buildFixture(true);
      const payload = await response.json();
      expect(payload.urls.json).toBe(
        pathToFileURL(join(serverDir, "assets", "data-DLgOuVZu.json")).href
      );
      expect(new URL(payload.urls.search).search).toBe("?v=1");
      expect(new URL(payload.urls.hash).hash).toBe("#frag");
      expect(payload.urls.search).toBe(
        `${pathToFileURL(join(serverDir, "assets", "a-CFNFVc4J.txt")).href}?v=1`
      );
      expect(payload.contents.json).toEqual({ ok: true });
    });
  }
);

async function temporaryDir(name: string) {
  const dir = await mkdtemp(join(tmpdir(), `nitro-native-assets-${name}-`));
  tmpDirs.push(dir);
  return dir;
}

async function buildFixture(dev = false) {
  const outputDir = await temporaryDir(dev ? "dev" : "prod");
  const nitro = await createNitro({
    rootDir: fixtureDir,
    builder,
    preset: "standard",
    dev,
    baseURL: "/base/",
    buildDir: join(outputDir, ".build"),
    output: { dir: outputDir },
    experimental: { rolldownNativeAssetUrls: true },
    logLevel: 0,
  });
  try {
    const compiled = dev
      ? new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error("Dev build timed out")), 15_000);
          nitro.hooks.hookOnce("compiled", () => {
            clearTimeout(timeout);
            resolve();
          });
        })
      : undefined;
    await prepare(nitro);
    await build(nitro);
    await compiled;
  } finally {
    await nitro.close();
  }
  const serverDir = nitro.options.output.serverDir;
  const entry = join(serverDir, "index.mjs");
  const { default: server } = await import(pathToFileURL(entry).href);
  const response = await server.fetch(new Request("http://localhost/base/"));
  expect(response.status).toBe(200);
  return { serverDir, response };
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
