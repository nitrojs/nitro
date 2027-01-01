import { describe, expect, it, vi } from "vitest";
import { defineHandler } from "nitro";
import { H3Event } from "h3";
import type { NitroRouteSchema, StandardResult } from "nitro/types";

function schema<T>(validate: (value: unknown) => StandardResult<T>) {
  return { "~standard": { version: 1, vendor: "test", validate } } as const;
}

describe("request schemas", () => {
  it("returns query, params, and body results with validation paths", async () => {
    const handler = defineHandler(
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
    const handler = defineHandler(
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

  it("does not stringify schemas or payload values when conversion fails", async () => {
    const { getRequestOpenAPI } = await import("nitro/h3");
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
