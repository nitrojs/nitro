import { describe, expect, it, vi } from "vitest";
import { defineHandler, defineSchemaHandler } from "nitro";
import { H3Event, setResponseStatus } from "h3";
import type { StandardResult } from "nitro/types";
import { getRequestOpenAPI, getResponseOpenAPI } from "../../src/runtime/internal/route-schema.ts";
import { safeResponse, validate } from "../../src/runtime/internal/validation.ts";

function schema<T>(validate: (value: unknown) => StandardResult<T>) {
  return { "~standard": { version: 1, vendor: "test", validate } } as const;
}

function convertibleSchema(jsonSchema: any) {
  return {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: () => jsonSchema },
    },
  } as const;
}

describe("request schemas", () => {
  it("keeps parameter locations independent for a shared schema", () => {
    const shared = convertibleSchema({
      type: "object",
      properties: { id: { type: "string" } },
    });
    const query = { in: "query", name: "id", required: false, schema: { type: "string" } };
    const path = { in: "path", name: "id", required: true, schema: { type: "string" } };

    expect(getRequestOpenAPI({ params: shared }).parameters).toEqual([path]);
    expect(getRequestOpenAPI({ query: shared, params: shared }).parameters).toEqual([query, path]);
    expect(getRequestOpenAPI({ query: shared }).parameters).toEqual([query]);
  });

  it("preserves converted property schemas on parameters", () => {
    const query = convertibleSchema({
      type: "object",
      required: ["page"],
      properties: {
        page: {
          type: "integer",
          format: "int32",
          enum: [1, 2],
          minimum: 1,
          description: "Page number",
        },
      },
    });

    expect(getRequestOpenAPI({ query }).parameters).toEqual([
      {
        in: "query",
        name: "page",
        required: true,
        description: "Page number",
        schema: {
          type: "integer",
          format: "int32",
          enum: [1, 2],
          minimum: 1,
          description: "Page number",
        },
      },
    ]);
  });

  it("returns query, params, and body results with validation paths", async () => {
    const handler = defineSchemaHandler(
      {
        query: schema<{ page: number }>(() => ({
          issues: [{ message: "Expected number", path: ["page"] }],
        })),
        body: schema<{ secret: string }>((value) => ({ value: value as { secret: string } })),
        params: schema<{ id: string }>((value) => ({ value: value as { id: string } })),
      },
      async (event) => ({
        query: await event.context.safeQuery(),
        body: await event.context.safeBody(),
      })
    );
    const response = await handler.fetch(
      new Request("http://localhost/?page=invalid", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ secret: "secret-value" }),
      })
    );
    await expect(response.json()).resolves.toEqual({
      query: { issues: [{ message: "Expected number", path: ["page"] }] },
      body: { value: { secret: "secret-value" } },
    });

    const event = new H3Event(new Request("http://localhost/42"));
    event.context.params = { id: "42" };
    await handler(event);
    expect(await (event.context.safeParams as () => Promise<unknown>)()).toEqual({
      value: { id: "42" },
    });
  });

  it("returns sanitized validation issues without exposing the request payload", async () => {
    const handler = defineSchemaHandler(
      { body: schema(() => ({ issues: [{ message: "Invalid body", path: ["secret"] }] })) },
      (event) => event.context.safeBody()
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await handler.fetch(
        new Request("http://localhost/", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ secret: "must-not-be-logged" }),
        })
      );
      expect(response.status).toBe(200);
      const error = await response.json();
      expect(error).toEqual({ issues: [{ message: "Invalid body", path: ["secret"] }] });
      expect(JSON.stringify(error)).not.toContain("must-not-be-logged");
    } finally {
      consoleError.mockRestore();
    }
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain("must-not-be-logged");
  });

  it("delegates to the base handler when no schema is used", async () => {
    const original = new Response("unchanged", { status: 201 });
    const handler = defineHandler(() => original);
    expect(await handler(new H3Event(new Request("http://localhost/")))).toBe(original);
  });

  it("omits conversion failures but preserves custom validation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const custom = schema((value) => ({ value }));
    const unsupported = schema((value) => ({ value: value as string }));
    const async = schema((value) => ({ value }));
    const failing = schema((value) => ({ value }));
    Object.assign(async["~standard"], {
      jsonSchema: { input: () => Promise.resolve({ type: "string" }) },
    });
    Object.assign(failing["~standard"], {
      jsonSchema: {
        input: () => {
          throw new Error("sensitive conversion failure");
        },
      },
    });
    try {
      expect(getRequestOpenAPI({ query: unsupported })).toEqual({});
      expect(getRequestOpenAPI({ body: async })).toEqual({});
      expect(getRequestOpenAPI({ body: failing })).toEqual({});
      expect(warn).toHaveBeenCalledTimes(3);
      expect(JSON.stringify(warn.mock.calls)).toContain("query");
      expect(JSON.stringify(warn.mock.calls)).not.toContain("sensitive conversion failure");
      await expect(validate(unsupported, "unchanged")).resolves.toEqual({
        value: "unchanged",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("consumes rejected asynchronous JSON Schema conversions", async () => {
    const rejected = schema((value) => ({ value }));
    Object.assign(rejected["~standard"], {
      jsonSchema: { input: () => Promise.reject(new Error("sensitive conversion failure")) },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      expect(getRequestOpenAPI({ body: rejected })).toEqual({});
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      process.off("unhandledRejection", unhandled);
      warn.mockRestore();
    }
  });

  it("preserves intentional empty and boolean JSON schemas", () => {
    for (const jsonSchema of [{}, true, false]) {
      expect(
        getRequestOpenAPI({ body: convertibleSchema(jsonSchema as Record<string, any>) })
      ).toEqual({
        requestBody: {
          content: { "application/json": { schema: jsonSchema } },
          required: true,
        },
      });
    }
  });

  it("does not stringify schemas or payload values when conversion fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const operation = getRequestOpenAPI({
        body: {
          "~standard": {
            version: 1,
            vendor: "test",
            validate: (value: unknown) => ({ value }),
            jsonSchema: {
              input: () => {
                throw new Error("sensitive-secret");
              },
            },
          },
        },
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("sensitive-secret");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("response schemas", () => {
  const responseSchema = (jsonSchema: any) => {
    const converted = convertibleSchema(jsonSchema);
    return {
      "~standard": {
        ...converted["~standard"],
        jsonSchema: { ...converted["~standard"].jsonSchema, output: () => jsonSchema },
      },
    };
  };

  it("documents converted output schemas for numeric and numeric-string statuses", () => {
    expect(
      getResponseOpenAPI({
        200: responseSchema({ type: "string" }),
        "201": responseSchema({}),
        202: responseSchema(true),
        204: responseSchema(false),
      })
    ).toMatchObject({
      "200": {
        description: "OK",
        content: { "application/json": { schema: { type: "string" } } },
      },
      "201": { content: { "application/json": { schema: {} } } },
      "202": { content: { "application/json": { schema: true } } },
      "204": { content: { "application/json": { schema: false } } },
    });
  });

  it("omits only missing, asynchronous, and failed response conversions", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const converted = responseSchema({});
    const unsupported = (jsonSchema: any) => ({
      "~standard": { ...converted["~standard"], jsonSchema },
    });
    try {
      expect(
        getResponseOpenAPI({
          200: converted,
          201: schema(() => ({ value: "ok" })),
          202: unsupported({ output: () => Promise.resolve({}) }),
          203: unsupported({
            output: () => {
              throw new Error("private");
            },
          }),
          204: converted,
        })
      ).toMatchObject({
        "200": { description: "OK" },
        "204": { description: "OK" },
      });
      expect(
        getResponseOpenAPI({
          201: schema(() => ({ value: "ok" })),
          202: unsupported({ output: () => Promise.resolve({}) }),
          203: unsupported({
            output: () => {
              throw new Error("private");
            },
          }),
        })
      ).toBeUndefined();
      expect(getResponseOpenAPI({ 201: schema(() => ({ value: "ok" })) })).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(7);
      expect(JSON.stringify(warn.mock.calls)).toContain("response 201");
      expect(JSON.stringify(warn.mock.calls)).toContain("converter missing");
      expect(JSON.stringify(warn.mock.calls)).toContain("asynchronous");
      expect(JSON.stringify(warn.mock.calls)).toContain("converter threw");
      expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
    } finally {
      warn.mockRestore();
    }
  });

  it("uses output conversion for response schemas", () => {
    const inputOnly = convertibleSchema({ type: "string" });
    expect(getResponseOpenAPI({ 200: inputOnly })).toBeUndefined();
    const output = {
      "~standard": {
        ...inputOnly["~standard"],
        jsonSchema: { input: () => ({}), output: () => ({ type: "object" }) },
      },
    };
    expect(getResponseOpenAPI({ 200: output })).toMatchObject({
      "200": { content: { "application/json": { schema: { type: "object" } } } },
    });
  });

  it("sanitizes response validation failures and validates the selected status", async () => {
    const handler = defineSchemaHandler(
      {
        responses: {
          404: schema<{ value: string }>(() => ({
            issues: [{ message: "Invalid response", path: [] }],
          })),
        },
      },
      async (event) => {
        setResponseStatus(event, 404);
        return safeResponse(event, { value: "must-not-be-exposed" });
      }
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await handler.fetch(new Request("http://localhost/"));
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(text).toContain("Response validation failed");
      expect(text).not.toContain("must-not-be-exposed");
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain("must-not-be-exposed");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("preserves ordinary responses without implicit validation", async () => {
    const validator = vi.fn((value: unknown) => ({ value: value as { value: string } }));
    const handler = defineSchemaHandler(
      { responses: { 200: schema<{ value: string }>(validator) } },
      async () => ({ value: "ordinary" })
    );
    const response = await handler.fetch(new Request("http://localhost/"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ value: "ordinary" });
    expect(validator).not.toHaveBeenCalled();
  });

  it("rejects a missing response schema", async () => {
    const handler = defineSchemaHandler(
      { responses: { 200: responseSchema({}) } },
      async (event) => {
        setResponseStatus(event, 201);
        return safeResponse(event, {});
      }
    );
    await expect(handler(new H3Event(new Request("http://localhost/")))).rejects.toThrow(
      "Response schema not found"
    );
  });
});
