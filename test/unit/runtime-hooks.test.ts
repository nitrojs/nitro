import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("#nitro/virtual/routing", () => ({ findRouteRules: () => [] }));

describe("runtime hooks", () => {
  afterEach(() => {
    delete (globalThis as any).__nitro__;
    vi.resetModules();
  });

  it("creates settled-cleanup hooks from a task-only app", async () => {
    const { useNitroHooks } = await import("../../src/runtime/internal/app.ts");
    const hooks = useNitroHooks();
    expect(typeof hooks.callHookSettled).toBe("function");

    const calls: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    hooks.hook("dev:reload", () => {
      calls.push("first");
      throw new Error("stop failed");
    });
    hooks.hook("dev:reload", () => {
      calls.push("second");
    });

    await expect(hooks.callHookSettled("dev:reload")).resolves.toBeUndefined();
    expect(calls).toEqual(["first", "second"]);
    expect(errorSpy).toHaveBeenCalledWith(
      "dev:reload hook failed",
      expect.objectContaining({ message: "stop failed" })
    );
    expect(useNitroHooks()).toBe(hooks);
  });
});
