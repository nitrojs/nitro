import { rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "pathe";
import type { ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const { createBuilder, createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

const root = fileURLToPath(new URL("./base-url-redirect-fixture", import.meta.url));

const redirects = [
  ["/app", "/app/"],
  ["/app?x=1", "/app/?x=1"],
];

describe("vite:baseURL redirect", () => {
  let server: ViteDevServer;
  let serverURL: string;

  beforeAll(async () => {
    server = await createServer({ root, logLevel: "warn" });
    await server.listen("0" as unknown as number);
    const addr = server.httpServer?.address() as { port: number; address: string; family: string };
    serverURL = `http://${addr.family === "IPv6" ? `[${addr.address}]` : addr.address}:${addr.port}`;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  test("redirects the base path without a trailing slash to the base", async () => {
    for (const [path, location] of redirects) {
      const res = await fetch(`${serverURL}${path}`, { redirect: "manual" });
      expect(res.status, path).toBe(302);
      expect(res.headers.get("location"), path).toBe(location);
    }
  });
});

describe("vite:baseURL redirect (production)", () => {
  let entryFetch: (req: Request) => Promise<Response>;

  beforeAll(async () => {
    const outDir = join(root, ".output");
    await rm(outDir, { recursive: true, force: true });
    const builder = await createBuilder({
      root,
      logLevel: "warn",
      nitro: { preset: "standard", output: { dir: outDir } },
    });
    await builder.buildApp();
    const { default: entry } = await import(pathToFileURL(join(outDir, "server/index.mjs")).href);
    entryFetch = entry.fetch;
  }, 60_000);

  test("redirects the base path without a trailing slash to the base", async () => {
    for (const [path, location] of redirects) {
      const res = await entryFetch(new Request(`http://localhost${path}`));
      expect(res.status, path).toBe(302);
      expect(res.headers.get("location"), path).toBe(location);
    }
  });
});
