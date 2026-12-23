import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "pathe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveRunnerDeps } from "../../src/dev/runner-deps.ts";

vi.mock("../../src/utils/dep.ts", () => ({
  ensureDep: vi.fn(async () => undefined),
}));

describe("resolveRunnerDeps (miniflare)", () => {
  const cleanup: string[] = [];

  afterEach(() => {
    for (const dir of cleanup.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createNitro(cloudflare?: Record<string, unknown>) {
    const rootDir = mkdtempSync(join(tmpdir(), "nitro-runner-deps-"));
    cleanup.push(rootDir);
    return {
      rootDir,
      nitro: {
        options: {
          rootDir,
          deps: {},
          cloudflare,
        },
      } as any,
    };
  }

  it("sets defaultPersistRoot when cloudflare.miniflareOptions is not configured", async () => {
    const { rootDir, nitro } = createNitro();
    const deps = await resolveRunnerDeps(nitro, "miniflare");
    expect(deps.miniflareOptions).toEqual({
      defaultPersistRoot: resolve(rootDir, ".wrangler/state/v3"),
    });
  });

  it("forwards cloudflare.miniflareOptions and lets user options override defaults", async () => {
    const { rootDir, nitro } = createNitro({
      miniflareOptions: {
        durableObjects: {
          ROOM: { className: "RoomObject", scriptName: "realtime-worker" },
        },
        defaultPersistRoot: "/custom/persist",
      },
    });
    const deps = await resolveRunnerDeps(nitro, "miniflare");
    expect(deps.miniflareOptions).toEqual({
      defaultPersistRoot: "/custom/persist",
      durableObjects: {
        ROOM: { className: "RoomObject", scriptName: "realtime-worker" },
      },
    });
    expect(deps.miniflareOptions).not.toEqual({
      defaultPersistRoot: resolve(rootDir, ".wrangler/state/v3"),
    });
  });
});
