import { beforeEach, describe, expect, it, vi } from "vitest";
import { glob } from "tinyglobby";
import type { Nitro } from "nitro/types";
import { warnModuleCount } from "../../src/presets/cloudflare/_module-count.ts";

vi.mock("tinyglobby", () => ({ glob: vi.fn() }));

const scan = vi.mocked(glob);

function createNitro(isStatic = false) {
  const warn = vi.fn();
  const nitro = {
    options: { static: isStatic, output: { serverDir: "/build/server" } },
    logger: { warn },
  } as unknown as Nitro;
  return { nitro, warn };
}

describe("Cloudflare Worker module warnings", () => {
  beforeEach(() => scan.mockReset());

  it("does not scan stale server output for a static build", async () => {
    const { nitro, warn } = createNitro(true);
    scan.mockResolvedValue(Array.from({ length: 5000 }, (_, i) => `chunks/${i}.mjs`));

    await warnModuleCount(nitro);

    expect(scan).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not warn below 5,000 modules", async () => {
    const { nitro, warn } = createNitro();
    scan.mockResolvedValue(Array.from({ length: 4999 }, (_, i) => `chunks/${i}.mjs`));

    await warnModuleCount(nitro);

    expect(scan).toHaveBeenCalledExactlyOnceWith("**/*.{js,mjs}", {
      cwd: "/build/server",
      onlyFiles: true,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns at 5,000 modules and identifies the largest directory", async () => {
    const { nitro, warn } = createNitro();
    scan.mockResolvedValue([
      "index.js",
      ...Array.from({ length: 3000 }, (_, i) => `chunks/assets/${i}.mjs`),
      ...Array.from({ length: 1999 }, (_, i) => `chunks/runtime/${i}.js`),
    ]);

    await warnModuleCount(nitro);

    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        /5000 JavaScript modules.*Largest directory: chunks\/assets \(3000 modules\)/
      )
    );
  });
});
