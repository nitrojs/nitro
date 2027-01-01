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

  test("generates request schemas from real Zod validators", async () => {
    const res = await fetch(`${serverURL}/_openapi.json`);
    expect(res.status).toBe(200);
    const spec: any = await res.json();
    const post = spec.paths["/api/schema-requests"].post;
    expect(post.parameters).toEqual([
      {
        in: "query",
        name: "search",
        required: false,
        schema: { type: "string" },
      },
    ]);
    expect(post.requestBody.required).toBe(true);

    const paramsRoute = spec.paths["/api/schema-params/{id}"].get;
    const idParameter = paramsRoute.parameters.find(
      (parameter: any) => parameter.name === "id" && parameter.in === "path"
    );
    expect(idParameter).toMatchObject({ required: true, schema: { type: "string" } });
    await expect((await fetch(`${serverURL}/api/schema-params/42`)).json()).resolves.toEqual({
      value: { id: 42 },
    });

    const validResponse = await fetch(`${serverURL}/api/schema-requests?search=test`, {
      method: "POST",
      body: JSON.stringify({ user: { id: "1", name: "Test" } }),
    });
    expect(validResponse.status).toBe(200);
    expect(await validResponse.json()).toMatchObject({
      query: { value: { search: "test" } },
      body: { value: { user: { id: "1", name: "Test" } } },
    });

    const invalidResponse = await fetch(`${serverURL}/api/schema-requests?search=test`, {
      method: "POST",
      body: "super-secret-payload",
    });
    expect(invalidResponse.status).toBe(400);
    const error = await invalidResponse.text();
    expect(error).not.toContain("super-secret-payload");
    expect(error).toContain("body");
    expect(post.requestBody.content["application/json"]).toMatchObject({
      schema: {
        type: "object",
        required: ["user"],
        properties: {
          user: {
            type: "object",
            required: ["id", "name"],
            properties: {
              id: { type: "string", minLength: 1 },
              name: { type: "string" },
            },
          },
        },
      },
    });
  });

  test("preserves explicit OpenAPI metadata over generated request schemas", async () => {
    const res = await fetch(`${serverURL}/_openapi.json`);
    expect(res.status).toBe(200);
    const spec: any = await res.json();
    const post = spec.paths["/api/schema-precedence"].post;
    expect(post.parameters).toEqual([
      {
        in: "query",
        name: "search",
        required: true,
        description: "Explicit query metadata",
        schema: { type: "string", description: "Explicit query schema" },
      },
    ]);
    expect(post.requestBody).toMatchObject({
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["user"],
            properties: { user: { type: "object" } },
          },
        },
      },
    });
    expect(post.responses["200"].description).toBe("OK");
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
