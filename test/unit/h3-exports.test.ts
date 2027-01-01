import { describe, expect, it } from "vitest";
import * as h3 from "h3";

describe("H3 exports", () => {
  it("preserves upstream handler identity across Nitro entry points", async () => {
    const nitro = await import("nitro");
    const nitroH3 = await import("nitro/h3");

    expect(nitro.defineHandler).toBe(h3.defineHandler);
    expect(nitro.defineEventHandler).toBe(h3.defineEventHandler);
    expect(nitroH3.defineHandler).toBe(h3.defineHandler);
    expect(nitroH3.defineEventHandler).toBe(h3.defineEventHandler);
  });

  it("keeps schema wrappers fetchable without changing bare handlers", async () => {
    const { defineSchemaHandler } = await import("nitro");
    const handler = () => "OK";
    expect(defineSchemaHandler(handler).fetch).toBeTypeOf("function");
    const response = await defineSchemaHandler({}, handler).fetch(new Request("http://localhost/"));
    expect(await response.text()).toBe("OK");
  });

  it("exposes only the explicit schema helper and not internal OpenAPI getters", async () => {
    const nitro = await import("nitro");
    const nitroH3 = await import("nitro/h3");

    expect(nitro.defineSchemaHandler).toBeTypeOf("function");
    for (const module of [nitro, nitroH3]) {
      expect(module).not.toHaveProperty("getRequestOpenAPI");
      expect(module).not.toHaveProperty("getResponseOpenAPI");
    }
    expect(nitroH3.defineSchemaHandler).toBe(nitro.defineSchemaHandler);
    expect(h3).not.toHaveProperty("defineSchemaHandler");
    expect(h3).not.toHaveProperty("getRequestOpenAPI");
    expect(h3).not.toHaveProperty("getResponseOpenAPI");
  });
});
