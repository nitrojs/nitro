import { afterEach, describe, expect, it, vi } from "vitest";
import { FastResponse } from "srvx";

const originalResponse = globalThis.Response;
const hasOwnBun = Object.hasOwn(globalThis, "Bun");
const hasOwnDeno = Object.hasOwn(globalThis, "Deno");
const bunDescriptor = Object.getOwnPropertyDescriptor(globalThis, "Bun");
const denoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "Deno");
const canOverrideBun =
  !bunDescriptor || (bunDescriptor.configurable && bunDescriptor.writable !== false);
const canOverrideDeno =
  !denoDescriptor || (denoDescriptor.configurable && denoDescriptor.writable !== false);
const originalBun = (globalThis as Record<string, unknown>).Bun;
const originalDeno = (globalThis as Record<string, unknown>).Deno;

function restoreGlobals() {
  globalThis.Response = originalResponse;
  if (canOverrideBun) {
    if (hasOwnBun) {
      (globalThis as Record<string, unknown>).Bun = originalBun;
    } else {
      delete (globalThis as Record<string, unknown>).Bun;
    }
  }
  if (canOverrideDeno) {
    if (hasOwnDeno) {
      (globalThis as Record<string, unknown>).Deno = originalDeno;
    } else {
      delete (globalThis as Record<string, unknown>).Deno;
    }
  }
}

describe("fast-response polyfill", () => {
  afterEach(() => {
    restoreGlobals();
    vi.resetModules();
  });

  it.skipIf(!canOverrideDeno && hasOwnDeno)(
    "skips replacing globalThis.Response under Bun",
    async () => {
      const sentinel = class NativeBunResponse extends Response {};
      globalThis.Response = sentinel as unknown as typeof Response;
      if (canOverrideBun) {
        (globalThis as Record<string, unknown>).Bun = {};
      }
      if (canOverrideDeno) {
        delete (globalThis as Record<string, unknown>).Deno;
      }
      vi.resetModules();

      await import("../../src/runtime/internal/polyfills/fast-response.ts");
      expect(globalThis.Response).toBe(sentinel);
    }
  );

  it.skipIf(!canOverrideBun && hasOwnBun)(
    "skips replacing globalThis.Response under Deno",
    async () => {
      const sentinel = class NativeDenoResponse extends Response {};
      globalThis.Response = sentinel as unknown as typeof Response;
      if (canOverrideBun) {
        delete (globalThis as Record<string, unknown>).Bun;
      }
      if (canOverrideDeno) {
        (globalThis as Record<string, unknown>).Deno = {};
      }
      vi.resetModules();

      await import("../../src/runtime/internal/polyfills/fast-response.ts");
      expect(globalThis.Response).toBe(sentinel);
    }
  );

  it.skipIf((!canOverrideBun && hasOwnBun) || (!canOverrideDeno && hasOwnDeno))(
    "replaces globalThis.Response with FastResponse on Node.js",
    async () => {
      const sentinel = class NodeNativeResponse extends Response {};
      globalThis.Response = sentinel as unknown as typeof Response;
      if (canOverrideBun) {
        delete (globalThis as Record<string, unknown>).Bun;
      }
      if (canOverrideDeno) {
        delete (globalThis as Record<string, unknown>).Deno;
      }
      vi.resetModules();

      await import("../../src/runtime/internal/polyfills/fast-response.ts");
      expect(globalThis.Response).toBe(FastResponse);
    }
  );
});
