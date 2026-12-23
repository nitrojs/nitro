import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import consola from "consola";
import { join } from "pathe";
import type { InlineConfig } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nitro } from "../../src/vite.ts";

const { createBuilder, preview } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

describe("vite: preview build info", () => {
  let root: string;
  const box = vi.spyOn(consola, "box").mockImplementation(() => {});

  const config = (): InlineConfig => ({
    root,
    configFile: false,
    logLevel: "warn",
    preview: { port: 0, open: false },
    plugins: [nitro({ preset: "node-server", serverDir: "./" })],
  });

  async function startAndClosePreview() {
    const server = await preview(config());
    const res = await fetch(new URL("/hello", server.resolvedUrls!.local[0]));
    await server.close();
    return res;
  }

  beforeAll(async () => {
    root = await mkdtemp(fileURLToPath(new URL(".tmp-preview-build-info-", import.meta.url)));
    await mkdir(join(root, "routes"), { recursive: true });
    await writeFile(join(root, "routes/hello.ts"), `export default () => "hello";`);
  });

  beforeEach(() => {
    box.mockClear();
  });

  afterAll(async () => {
    box.mockRestore();
    await rm(root, { recursive: true, force: true });
  });

  it("prints it for a standalone preview", async () => {
    await mkdir(join(root, ".output"), { recursive: true });
    await writeFile(
      join(root, ".output/nitro.json"),
      JSON.stringify({ preset: "node-server", versions: { nitro: "3" } })
    );
    await startAndClosePreview();
    expect(box).toHaveBeenCalledWith(expect.objectContaining({ title: " [Build Info] " }));
  });

  // Like TanStack Start, which prerenders with a preview server (#4438)
  it("does not print it for a preview started from a `buildApp` hook", async () => {
    let body: string | undefined;
    const buildConfig = config();
    buildConfig.plugins!.push({
      name: "test:prerender",
      enforce: "post",
      buildApp: {
        order: "post",
        async handler() {
          body = await (await startAndClosePreview()).text();
        },
      },
    });
    const builder = await createBuilder(buildConfig);
    await builder.buildApp();
    expect(body).toBe("hello");
    expect(box).not.toHaveBeenCalled();
  });
});
