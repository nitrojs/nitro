import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, copyPublicAssets, createNitro, prepare, prerender } from "nitro/builder";
import { join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";

const fixtureDir = fileURLToPath(new URL("../vite/server-entry-fixture", import.meta.url));
const outBase = join(tmpdir(), `nitro-static-skip-${process.pid}`);

describe("production static middleware registration", () => {
  afterAll(async () => {
    await rm(outBase, { recursive: true, force: true });
  });

  it.each(["rolldown", "vite"] as const)(
    "omits the static middleware when a %s build has no public assets",
    async (builder) => {
      const outDir = join(outBase, `empty-${builder}`);
      const nitro = await createNitro({
        rootDir: fixtureDir,
        preset: "standard",
        serveStatic: true,
        builder,
        output: { dir: outDir },
      });
      try {
        await prepare(nitro);
        if (builder !== "vite") {
          await copyPublicAssets(nitro);
        }
        await build(nitro);
      } finally {
        await nitro.close();
      }

      const entryPath = join(outDir, "server/index.mjs");
      const entryCode = await readFile(entryPath, "utf8");
      expect(entryCode).not.toContain("accept-encoding");
      expect(entryCode).not.toContain("Accept-Encoding");

      const mod = await import(pathToFileURL(entryPath).href);
      const res = await mod.default.fetch(new Request("http://localhost/generated.js"));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("console.log('generated')");
    },
    30_000
  );

  it.each(["rolldown", "vite"] as const)(
    "registers the static middleware when a %s build only has prerendered output",
    async (builder) => {
      const outDir = join(outBase, `prerender-${builder}`);
      const nitro = await createNitro({
        rootDir: fixtureDir,
        preset: "standard",
        serveStatic: true,
        builder,
        prerender: { routes: ["/generated.js"] },
        output: { dir: outDir },
      });
      try {
        await prepare(nitro);
        if (builder !== "vite") {
          await copyPublicAssets(nitro);
          await prerender(nitro);
        }
        await build(nitro);
      } finally {
        await nitro.close();
      }

      const entryPath = join(outDir, "server/index.mjs");
      const mod = await import(pathToFileURL(entryPath).href);
      const res = await mod.default.fetch(new Request("http://localhost/generated.js"));
      expect(res.status).toBe(200);
      expect(res.headers.get("etag")).toBeTruthy();
      expect(await res.text()).toBe("console.log('generated')");
    },
    60_000
  );
});
