import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { describe, expect, it, vi } from "vitest";
import type { Nitro } from "nitro/types";
import {
  generateImmutableManifest,
  setupImmutableStaticFiles,
} from "../../src/presets/vercel/immutable.ts";

function createNitro(options: { baseURL: string; immutableStaticFiles?: boolean }) {
  const warn = vi.fn();
  const nitro = {
    options: {
      baseURL: options.baseURL,
      framework: { name: "nitro" },
      vercel: { immutableStaticFiles: options.immutableStaticFiles ?? true },
    },
    logger: { withTag: () => ({ warn, info: vi.fn() }) },
  } as unknown as Nitro;
  return { nitro, warn };
}

describe("vercel: setupImmutableStaticFiles", () => {
  it("sets buildAssetsDir for a root baseURL", () => {
    const { nitro, warn } = createNitro({ baseURL: "/" });
    setupImmutableStaticFiles(nitro);
    expect(nitro.options.buildAssetsDir).toBe("_vercel/immutable/nitro");
    expect(nitro.options.vercel!.immutableStaticFiles).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("disables and warns for a non-root baseURL", () => {
    const { nitro, warn } = createNitro({ baseURL: "/app/" });
    setupImmutableStaticFiles(nitro);
    expect(nitro.options.vercel!.immutableStaticFiles).toBe(false);
    expect(nitro.options.buildAssetsDir).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("non-root `baseURL`"));
  });

  it("is a no-op when not enabled", () => {
    const { nitro, warn } = createNitro({ baseURL: "/app/", immutableStaticFiles: false });
    setupImmutableStaticFiles(nitro);
    expect(nitro.options.buildAssetsDir).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});

const BUILD_ASSETS_DIR = "_vercel/immutable/nitro";

async function createManifestNitro(options: { files: string[]; flags?: Map<string, boolean> }) {
  const root = await mkdtemp(join(tmpdir(), "nitro-vercel-immutable-"));
  const publicDir = join(root, "static");
  for (const file of options.files) {
    const path = join(publicDir, BUILD_ASSETS_DIR, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file);
  }
  const warn = vi.fn();
  const info = vi.fn();
  const nitro = {
    options: {
      baseURL: "/",
      buildAssetsDir: BUILD_ASSETS_DIR,
      output: { dir: root, publicDir },
      vercel: { immutableStaticFiles: true },
    },
    _assetsImmutable: options.flags,
    logger: { withTag: () => ({ warn, info }) },
  } as unknown as Nitro;
  return { nitro, root, warn, info };
}

describe("vercel: generateImmutableManifest", () => {
  it("lists only immutable-flagged files and warns about skipped ones", async () => {
    const { nitro, root, warn, info } = await createManifestNitro({
      files: ["app-abc123.js", "fixed.js", "unknown.js"],
      flags: new Map([
        [`${BUILD_ASSETS_DIR}/app-abc123.js`, true],
        [`${BUILD_ASSETS_DIR}/fixed.js`, false],
      ]),
    });
    try {
      await generateImmutableManifest(nitro);
      const manifest = JSON.parse(await readFile(join(root, "immutable.json"), "utf8"));
      expect(manifest).toEqual({
        version: 1,
        hashes: {
          "/_vercel/immutable/nitro/app-abc123.js": "/_vercel/immutable/nitro/app-abc123.js",
        },
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("fixed.js"));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("unknown.js"));
      expect(info).toHaveBeenCalledWith("Generated immutable manifest (1 files).");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("lists all files when immutable flags are unavailable", async () => {
    const { nitro, root, warn, info } = await createManifestNitro({
      files: ["app-abc123.js", "fixed.js"],
    });
    try {
      await generateImmutableManifest(nitro);
      const manifest = JSON.parse(await readFile(join(root, "immutable.json"), "utf8"));
      expect(Object.keys(manifest.hashes).sort()).toEqual([
        "/_vercel/immutable/nitro/app-abc123.js",
        "/_vercel/immutable/nitro/fixed.js",
      ]);
      expect(warn).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith("Generated immutable manifest (2 files).");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
