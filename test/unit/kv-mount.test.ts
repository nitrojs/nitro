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

  it("only fails operations on the mount with an unset variable", async () => {
    const storage = createStorage();
    const driver = vi.fn(() => memory());
    mountKV(storage, "/broken", driver, { url: "{{NITRO_TEST_UNSET}}" });
    expect(driver).not.toHaveBeenCalled();
    mountKV(storage, "/data", driver, {});

    await storage.setItem("data:foo", "bar");
    expect(await storage.getItem("data:foo")).toBe("bar");
    expect(await storage.getKeys("data")).toEqual(["data:foo"]);

    const message = '`NITRO_TEST_UNSET` used in kv mount "/broken" is not set';
    await expect(storage.getItem("broken:foo")).rejects.toThrow(message);
    await expect(storage.getItemRaw("broken:foo")).rejects.toThrow(message);
    await expect(storage.setItem("broken:foo", "bar")).rejects.toThrow(message);
    await expect(storage.setItemRaw("broken:foo", "bar")).rejects.toThrow(message);
    await expect(storage.removeItem("broken:foo")).rejects.toThrow(message);
    await expect(storage.hasItem("broken:foo")).rejects.toThrow(message);
    await expect(storage.getKeys("broken")).rejects.toThrow(message);
    await expect(storage.clear("broken")).rejects.toThrow(message);
    await storage.dispose();
  });

  it("only fails operations on the mount whose driver throws when created", async () => {
    const storage = createStorage();
    const driver = () => {
      throw new Error("Missing required option `base`.");
    };
    mountKV(storage, "/broken", driver, { base: "" });
    await storage.setItem("foo", "bar");
    expect(await storage.getItem("foo")).toBe("bar");
    await expect(storage.getItem("broken:foo")).rejects.toThrow("Missing required option `base`.");
  });
});
