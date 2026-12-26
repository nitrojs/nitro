import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { glob } from "tinyglobby";
import { warnCloudflareModuleLimit } from "../../src/presets/cloudflare/utils.ts";

vi.mock("tinyglobby", () => ({ glob: vi.fn() }));

const roots: string[] = [];

function createNitroStub(options: { static?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "nitro-cf-limit-"));
  roots.push(root);
  const serverDir = join(root, ".output/server");
  mkdirSync(serverDir, { recursive: true });
  return {
    options: {
      static: options.static ?? false,
      output: { serverDir },
    },
    logger: { warn: vi.fn() },
  } as any;
}

afterEach(() => {
  vi.mocked(glob).mockReset();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("warnCloudflareModuleLimit", () => {
  it("does not warn below the Cloudflare module limit", async () => {
    const nitro = createNitroStub();
    vi.mocked(glob).mockResolvedValue(Array.from({ length: 4999 }, (_, i) => `assets/m${i}.mjs`));

    await warnCloudflareModuleLimit(nitro);

    expect(nitro.logger.warn).not.toHaveBeenCalled();
  });

  it("warns at 5,000 modules and names the largest directory", async () => {
    const nitro = createNitroStub();
    vi.mocked(glob).mockResolvedValue([
      ...Array.from({ length: 4999 }, (_, i) => `assets/m${i}.mjs`),
      "chunks/index.js",
    ]);

    await warnCloudflareModuleLimit(nitro);

    expect(glob).toHaveBeenCalledWith(["**/*.js", "**/*.mjs"], {
      cwd: nitro.options.output.serverDir,
      absolute: false,
      dot: true,
    });
    expect(nitro.logger.warn).toHaveBeenCalledOnce();
    const [message] = nitro.logger.warn.mock.calls[0]!;
    expect(message).toContain("5000 JavaScript modules");
    expect(message).toContain("may exceed Cloudflare's limit");
    expect(message).toContain("`assets`");
    expect(message).toContain("(4999)");
  });

  it("does not warn for static builds", async () => {
    const nitro = createNitroStub({ static: true });
    vi.mocked(glob).mockResolvedValue(Array.from({ length: 5000 }, (_, i) => `assets/m${i}.mjs`));

    await warnCloudflareModuleLimit(nitro);

    expect(glob).not.toHaveBeenCalled();
    expect(nitro.logger.warn).not.toHaveBeenCalled();
  });
});
