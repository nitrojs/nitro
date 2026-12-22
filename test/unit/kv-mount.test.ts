import { createStorage } from "unstorage";
import memory from "unstorage/drivers/memory";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mountKV } from "../../src/runtime/internal/kv-mount.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mountKV", () => {
  it("creates the driver with expanded options", () => {
    vi.stubEnv("REDIS_URL", "redis://internal");
    const driver = vi.fn(() => memory());
    mountKV(createStorage(), "/cache", driver, { url: "{{REDIS_URL}}" });
    expect(driver).toHaveBeenCalledExactlyOnceWith({ url: "redis://internal" });
  });

  it("skips only the mount with an unset variable and warns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const storage = createStorage();
    const driver = vi.fn(() => memory());
    mountKV(storage, "/broken", driver, { url: "{{NITRO_TEST_UNSET}}" });
    expect(driver).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('`NITRO_TEST_UNSET` used in kv mount "/broken" is not set')
    );
    mountKV(storage, "/data", driver, {});
    expect(storage.getMounts().map((m) => m.base)).toEqual(["data:", ""]);

    await storage.setItem("broken:foo", "bar");
    expect(await storage.getItem("broken:foo")).toBe("bar");
    warn.mockRestore();
  });
});
