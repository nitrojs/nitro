import { fileURLToPath } from "node:url";
import { joinURL } from "ufo";
import type { ViteDevServer } from "vite";
import type { NitroVitePluginAPI } from "nitro/vite";
import { beforeAll, afterAll, describe, expect, test } from "vitest";

const { createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

describe.each(["/", "/app/"])("vite:plugin api hasRoute (baseURL: %s)", (baseURL) => {
  let server: ViteDevServer;
  let api: NitroVitePluginAPI;

  const rootDir = fileURLToPath(new URL("./route-api-fixture", import.meta.url));
  const originalCwd = process.cwd();
  const url = (path: string) => joinURL(baseURL, path);

  beforeAll(async () => {
    process.env.NITRO_TEST_BASE_URL = baseURL;
    process.chdir(rootDir);
    server = await createServer({ root: rootDir, logLevel: "warn" });
    api = server.config.plugins.find((p) => p.name === "nitro")?.api;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
    delete process.env.NITRO_TEST_BASE_URL;
    process.chdir(originalCwd);
  });

  test("exposes the nitro instance", () => {
    expect(api.nitro?.options.baseURL).toBe(baseURL);
  });

  test("matches explicit routes", () => {
    expect(api.hasRoute("GET", url("/api/hello"))).toBe(true);
    expect(api.hasRoute("POST", url("/api/hello?x=1"))).toBe(true);
  });

  test("matches method-specific routes", () => {
    expect(api.hasRoute("GET", url("/api/items"))).toBe(true);
    expect(api.hasRoute("get", url("/api/items"))).toBe(true);
    expect(api.hasRoute("HEAD", url("/api/items"))).toBe(true);
    expect(api.hasRoute("POST", url("/api/items"))).toBe(false);
    expect(api.hasRoute("OPTIONS", url("/api/items"))).toBe(false);
  });

  test("matches dev handlers and dev proxies", () => {
    expect(api.hasRoute("GET", url("/_dev/a.js"))).toBe(true);
    expect(api.hasRoute("HEAD", url("/_dev/a.js"))).toBe(true);
    expect(api.hasRoute("GET", url("/_proxy/a.js"))).toBe(true);
  });

  test("does not match the renderer catch-all", () => {
    expect(api.hasRoute("GET", url("/"))).toBe(false);
    expect(api.hasRoute("GET", url("/some/page"))).toBe(false);
    expect(api.hasRoute("GET", url("/_assets/app.vue"))).toBe(false);
  });

  test("matches explicit routes under `/__`", () => {
    expect(api.hasRoute("GET", url("/_assets/__custom/a"))).toBe(true);
    expect(api.hasRoute("GET", url("/_assets/__vite_ping"))).toBe(false);
  });

  test("does not match routes of mounted Vite middleware", () => {
    expect(api.hasRoute("GET", url("/_assets/mounted/a"))).toBe(false);
    expect(api.hasRoute("GET", url("/_assets/mounted"))).toBe(false);
  });

  test("matches explicit routes under `/@`", () => {
    expect(api.hasRoute("GET", url("/_assets/@account"))).toBe(true);
    expect(api.hasRoute("POST", url("/_assets/@account"))).toBe(true);
  });

  test("does not match Vite paths", () => {
    expect(api.hasRoute("GET", url("/_assets/@vite/client"))).toBe(false);
    expect(api.hasRoute("GET", url("/_assets/@fs/tmp/a.js"))).toBe(false);
    expect(api.hasRoute("GET", url("/_assets/@id/virtual"))).toBe(false);
  });
});
