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

  test("merges explicit responses without dropping generated request metadata", async () => {
    const res = await fetch(`${serverURL}/_openapi.json`);
    expect(res.status).toBe(200);
    const spec: any = await res.json();
    const post = spec.paths["/api/schema-meta-merge/{id}"].post;
    expect(post.summary).toBe("Explicit summary");
    expect(post.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ in: "query", name: "preview", required: false }),
        expect.objectContaining({ in: "path", name: "id", required: true }),
      ])
    );
    expect(post.requestBody).toEqual({ description: "Explicit body override" });
    expect(post.responses).toEqual({ "199": { description: "Custom created" } });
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
        description: "Search text",
        schema: expect.objectContaining({
          type: "string",
          minLength: 1,
          description: "Search text",
        }),
      },
      {
        in: "query",
        name: "page",
        required: false,
        description: "Page number",
        schema: expect.objectContaining({
          type: "integer",
          minimum: 1,
          description: "Page number",
        }),
      },
      {
        in: "query",
        name: "state",
        required: false,
        description: "Result state",
        schema: expect.objectContaining({
          type: "string",
          enum: ["active", "archived"],
          description: "Result state",
        }),
      },
      {
        in: "query",
        name: "contact",
        required: false,
        description: "Contact email",
        schema: expect.objectContaining({
          type: "string",
          format: "email",
          description: "Contact email",
        }),
      },
    ]);
    expect(post.requestBody.required).toBe(true);

    const paramsRoute = spec.paths["/api/schema-params/{id}"].get;
    const parameterSchema = expect.objectContaining({
      type: "integer",
      minimum: 1,
      description: "Identifier",
    });
    expect(paramsRoute.parameters).toEqual([
      {
        in: "query",
        name: "id",
        required: true,
        description: "Identifier",
        schema: parameterSchema,
      },
      {
        in: "path",
        name: "id",
        required: true,
        description: "Identifier",
        schema: parameterSchema,
      },
    ]);
    await expect((await fetch(`${serverURL}/api/schema-params/42`)).json()).resolves.toEqual({
      value: { id: 42 },
    });

    const sharedQueryRoute = spec.paths["/api/schema-location-query"].get;
    expect(sharedQueryRoute.parameters).toEqual([
      {
        in: "query",
        name: "id",
        required: true,
        description: "Identifier",
        schema: parameterSchema,
      },
    ]);
    await expect(
      (await fetch(`${serverURL}/api/schema-location-query?id=42`)).json()
    ).resolves.toEqual({ value: { id: 42 } });

    const validResponse = await fetch(
      `${serverURL}/api/schema-requests?search=test&page=2&state=active&contact=test%40example.com`,
      {
        method: "POST",
        body: JSON.stringify({ user: { id: "1", name: "Test" } }),
      }
    );
    expect(validResponse.status).toBe(200);
    expect(await validResponse.json()).toMatchObject({
      query: {
        value: { search: "test", page: 2, state: "active", contact: "test@example.com" },
      },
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

  test("generates response schemas and safely validates real responses", async () => {
    const res = await fetch(`${serverURL}/_openapi.json`);
    const spec: any = await res.json();
    expect(spec.paths["/api/schema-responses/{id}"].get.responses[200]).toMatchObject({
      content: {
        "application/json": {
          schema: {
            type: "array",
            items: {
              type: "object",
              properties: { id: { type: "string" }, name: { type: "string" } },
            },
          },
        },
      },
    });
    const response = await fetch(`${serverURL}/api/schema-responses/1`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([{ id: "1", name: "Ada" }]);
  });

  test("preserves explicit OpenAPI metadata over generated request and response schemas", async () => {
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

    expect(spec.paths["/api/schema-response-precedence/{id}"].get).toMatchObject({
      responses: {
        "200": {
          description: "List of users",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/Error" },
            },
          },
        },
      },
    });
  });

  test("preserves generated response schemas next to explicit statuses", async () => {
    const res = await fetch(`${serverURL}/_openapi.json`);
    const spec: any = await res.json();
    expect(spec.paths["/api/schema-response-merge/{id}"].get).toMatchObject({
      responses: {
        "200": {
          content: { "application/json": { schema: expect.objectContaining({ type: "object" }) } },
        },
        "199": { description: "Early hints", content: {} },
        "400": {
          description: "Invalid identifier",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/Error" } },
          },
        },
        "404": {
          description: "Missing user",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/Error" } },
          },
        },
      },
    });
    expect(spec.paths["/api/schema-response-merge/{id}"].get.parameters).toEqual(
      expect.arrayContaining([
        { in: "path", name: "id", required: true, schema: { type: "string" } },
      ])
    );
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
