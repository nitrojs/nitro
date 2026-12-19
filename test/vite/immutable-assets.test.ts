import { fileURLToPath } from "node:url";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import type { Plugin } from "vite";
import { describe, expect, it } from "vitest";
import { nitro } from "../../src/vite.ts";

const { createBuilder } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

const rootDir = fileURLToPath(new URL("./immutable-assets-fixture", import.meta.url));

describe("vite: immutable asset metadata", () => {
  it("lists only immutable-flagged files in the Vercel immutable manifest", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "nitro-vite-immutable-"));
    const fixedPlugin: Plugin = {
      name: "test:fixed-asset",
      generateBundle() {
        if (this.environment.name === "client") {
          this.emitFile({
            type: "asset",
            fileName: "_vercel/immutable/nitro/fixed.txt",
            source: "fixed",
          });
        }
      },
    };
    const originalCwd = process.cwd();
    process.chdir(rootDir);
    try {
      const builder = await createBuilder({
        root: rootDir,
        configFile: false,
        logLevel: "warn",
        environments: {
          client: { build: { rollupOptions: { input: "./entry-client.ts" } } },
          ssr: { build: { rollupOptions: { input: "./entry-server.ts" } } },
        },
        plugins: [
          fixedPlugin,
          nitro({
            preset: "vercel",
            framework: { name: "nitro", version: "3.x" },
            vercel: { immutableStaticFiles: true },
            output: { dir: outDir },
            buildDir: join(outDir, ".nitro"),
          }),
        ],
      });
      await builder.buildApp();
    } finally {
      process.chdir(originalCwd);
    }

    try {
      const manifest = JSON.parse(await readFile(join(outDir, "immutable.json"), "utf8"));
      const keys = Object.keys(manifest.hashes);
      expect(
        keys.some((key) => /^\/_vercel\/immutable\/nitro\/entry-client-[\w-]+\.js$/.test(key))
      ).toBe(true);
      expect(
        keys.some((key) => /^\/_vercel\/immutable\/nitro\/entry-client-[\w-]+\.css$/.test(key))
      ).toBe(true);
      expect(keys).not.toContain("/_vercel/immutable/nitro/fixed.txt");
      expect(await readFile(join(outDir, "static/_vercel/immutable/nitro/fixed.txt"), "utf8")).toBe(
        "fixed"
      );
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 60_000);
});
