import { afterEach, describe, expect, it, vi } from "vitest";

const OriginalResponse = globalThis.Response;
const isNativeBun = typeof (globalThis as any).Bun !== "undefined";
const isNativeDeno = typeof (globalThis as any).Deno !== "undefined";

const FakeFastResponse = vi.hoisted(() => class FakeFastResponse extends Response {});

vi.mock("srvx", () => ({
  FastResponse: FakeFastResponse,
}));

describe("fast-response polyfill", () => {
  afterEach(() => {
    globalThis.Response = OriginalResponse;
    if (!isNativeBun) {
      delete (globalThis as any).Bun;
    }
    if (!isNativeDeno) {
      delete (globalThis as any).Deno;
    }
    vi.resetModules();
  });

  it.skipIf(isNativeBun || isNativeDeno)(
    "replaces globalThis.Response with srvx FastResponse on Node.js",
    async () => {
      await import("../../src/runtime/internal/polyfills/fast-response.ts");
      expect(globalThis.Response).toBe(FakeFastResponse);
    }
  );

  it("does not overwrite globalThis.Response under Bun", async () => {
    if (!isNativeBun) {
      (globalThis as any).Bun = {};
    }
    await import("../../src/runtime/internal/polyfills/fast-response.ts");
    expect(globalThis.Response).toBe(OriginalResponse);
  });

  it.skipIf(isNativeBun)("does not overwrite globalThis.Response under Deno", async () => {
    if (!isNativeDeno) {
      (globalThis as any).Deno = {};
    }
    await import("../../src/runtime/internal/polyfills/fast-response.ts");
    expect(globalThis.Response).toBe(OriginalResponse);
  });
});
