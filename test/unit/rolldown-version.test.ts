import type { Nitro } from "nitro/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("warnOutdatedRolldown", () => {
  let warnOutdatedRolldown: typeof import("../../src/build/rolldown/_version.ts").warnOutdatedRolldown;
  const warn = vi.fn();

  beforeEach(async () => {
    warn.mockReset();
    vi.resetModules();
    ({ warnOutdatedRolldown } = await import("../../src/build/rolldown/_version.ts"));
  });

  const check = (version: string | undefined, options: Partial<Nitro["options"]>) =>
    warnOutdatedRolldown({ options, logger: { warn } } as unknown as Nitro, {
      version,
      update: "`rolldown@1.5.0`",
    });

  it.each(["1.0.0-rc.9", "1.0.0", "1.2.19", "1.4.0"])(
    "warns for %s in single-file bundles",
    (v) => {
      check(v, { dev: true });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/`rolldown@1\..*update to `rolldown@1\.5\.0` or later/)
      );
    }
  );

  it("warns for production builds with `inlineDynamicImports`, once per version", () => {
    check("1.4.0", { inlineDynamicImports: true });
    check("1.4.0", { inlineDynamicImports: true });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does not warn for builds with chunks", () => {
    check("1.4.0", { dev: false, inlineDynamicImports: false });
    expect(warn).not.toHaveBeenCalled();
  });

  // `undefined`: Vite 7 does not use rolldown
  it.each(["1.5.0", "1.5.1", "1.10.0", "2.0.0", undefined])("does not warn for %s", (v) => {
    check(v, { dev: true });
    expect(warn).not.toHaveBeenCalled();
  });
});
