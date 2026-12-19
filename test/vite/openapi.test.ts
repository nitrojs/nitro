import { fileURLToPath } from "node:url";
import type { ViteDevServer } from "vite";
import { describe, test, expect, beforeAll, afterAll } from "vitest";

const { createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

describe("openapi", () => {
  let server: ViteDevServer;
  let serverURL: string;

  const rootDir = fileURLToPath(new URL("./openapi-fixture", import.meta.url));

  beforeAll(async () => {
    server = await createServer({ root: rootDir, logLevel: "warn" });
    await server.listen("0" as unknown as number);
    const addr = server.httpServer?.address() as {
      port: number;
      address: string;
      family: string;
    };
    serverURL = `http://${addr.family === "IPv6" ? `[${addr.address}]` : addr.address}:${addr.port}`;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  test("extracts defineRouteMeta", async () => {
    const res = await fetch(`${serverURL}/_openapi.json`);
    const spec: Record<string, any> = await res.json();

    expect(spec.openapi).toMatch(/^3\.\d+\.\d+$/);
    expect(spec.paths?.["/api/meta/test"]).toBeDefined();
    expect(spec.paths["/api/meta/test"].get.description).toBe("Vite builder route description");
    expect(spec.paths["/api/meta/test"].get.tags).toEqual(["test"]);

    const routeRes = await fetch(`${serverURL}/api/meta/test`);
    expect(routeRes.status).toBe(200);
    expect(await routeRes.json()).toEqual({ status: "OK" });
  });

  test("hides routes with openAPIEnabled: false", async () => {
    const res = await fetch(`${serverURL}/_openapi.json`);
    const spec: Record<string, any> = await res.json();

    // Hidden with `defineRouteMeta`
    expect(spec.paths["/api/hidden"]).toBeUndefined();
    // Hidden with a route rule
    expect(spec.paths["/api/admin/users"]).toBeUndefined();
    // A more specific route rule enables the route again
    expect(spec.paths["/api/admin/health"]).toBeDefined();
    // `defineRouteMeta` takes precedence over route rules
    expect(spec.paths["/api/admin/docs"]).toBeDefined();
    // A method-scoped route rule only hides that method
    expect(spec.paths["/api/methods"].get).toBeDefined();
    expect(spec.paths["/api/methods"].post).toBeUndefined();
    // A route without a method is documented as GET, so a GET rule hides it
    expect(spec.paths["/api/example"]).toBeUndefined();
    // A HEAD rule takes precedence over the GET rule it would inherit
    expect(spec.paths["/api/check"].head).toBeDefined();
    // Route rules match non-ASCII paths
    expect(Object.keys(spec.paths).filter((path) => path.includes("caf"))).toEqual([]);
    // Global definitions of hidden routes are kept
    expect(spec.components.schemas.Shared).toEqual({ type: "object" });
    // Other routes are kept
    expect(spec.paths["/api/meta/test"]).toBeDefined();

    // Hidden routes are still served
    for (const path of ["/api/hidden", "/api/admin/users"]) {
      const routeRes = await fetch(`${serverURL}${path}`);
      expect(routeRes.status).toBe(200);
      expect(await routeRes.json()).toEqual({ status: "OK" });
    }
  });

  test("serves swagger UI with meta", async () => {
    const res = await fetch(`${serverURL}/_swagger`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<title>OpenAPI Test API</title>");
    expect(html).toContain('<meta name="description" content="OpenAPI Test Description"');
  });

  test("serves scalar UI with meta", async () => {
    const res = await fetch(`${serverURL}/_scalar`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<title>OpenAPI Test API</title>");
    expect(html).toContain('<meta name="description" content="OpenAPI Test Description"');
  });
});
