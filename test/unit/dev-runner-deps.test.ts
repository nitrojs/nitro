import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { satisfies } from "semver";
import { afterEach, describe, expect, it } from "vitest";
import { resolveRunnerDeps } from "../../src/dev/runner-deps.ts";
import { deps } from "../../src/utils/_deps.ts";

describe("resolveRunnerDeps (miniflare)", () => {
  const cleanup: string[] = [];

  function createNitroStub(
    overrides: {
      compatibilityDate?: { default?: string; cloudflare?: string };
      wrangler?: Record<string, any>;
      wranglerEnv?: string;
    } = {}
  ) {
    const rootDir = mkdtempSync(join(tmpdir(), "nitro-runner-deps-"));
    cleanup.push(rootDir);
    return {
      rootDir,
      nitro: {
        options: {
          rootDir,
          compatibilityDate: overrides.compatibilityDate ?? { default: "2026-11-01" },
          cloudflare: {
            wrangler: overrides.wrangler,
            wranglerEnv: overrides.wranglerEnv,
          },
        },
      } as any,
    };
  }

  afterEach(() => {
    for (const dir of cleanup.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("forwards nitro compatibilityDate.default when wrangler has no compatibility_date", async () => {
    const { nitro } = createNitroStub({ compatibilityDate: { default: "2026-11-01" } });
    const runnerDeps = await resolveRunnerDeps(nitro, "miniflare");
    expect(runnerDeps.compatibilityDate).toBe("2026-11-01");
  });

  it("prefers compatibilityDate.cloudflare over compatibilityDate.default", async () => {
    const { nitro } = createNitroStub({
      compatibilityDate: { default: "2026-12-01", cloudflare: "2026-10-15" },
    });
    const runnerDeps = await resolveRunnerDeps(nitro, "miniflare");
    expect(runnerDeps.compatibilityDate).toBe("2026-10-15");
  });

  it("forwards nitro compatibilityDate when wrangler.json exists without compatibility_date", async () => {
    const { rootDir, nitro } = createNitroStub({ compatibilityDate: { default: "2026-11-01" } });
    writeFileSync(join(rootDir, "wrangler.json"), JSON.stringify({ name: "app" }));
    const runnerDeps = await resolveRunnerDeps(nitro, "miniflare");
    expect(runnerDeps.compatibilityDate).toBe("2026-11-01");
  });

  it("lets wrangler.json compatibility_date take precedence", async () => {
    const { rootDir, nitro } = createNitroStub({ compatibilityDate: { default: "2026-12-01" } });
    writeFileSync(
      join(rootDir, "wrangler.json"),
      JSON.stringify({ name: "app", compatibility_date: "2026-10-01" })
    );
    const runnerDeps = await resolveRunnerDeps(nitro, "miniflare");
    expect(runnerDeps.compatibilityDate).toBeUndefined();
  });

  it("lets inline cloudflare.wrangler compatibility_date take precedence", async () => {
    const { nitro } = createNitroStub({
      compatibilityDate: { default: "2026-12-01" },
      wrangler: { compatibility_date: "2026-10-01" },
    });
    const runnerDeps = await resolveRunnerDeps(nitro, "miniflare");
    expect(runnerDeps.compatibilityDate).toBeUndefined();
  });

  it("lets selected wranglerEnv compatibility_date take precedence", async () => {
    const { rootDir, nitro } = createNitroStub({
      compatibilityDate: { default: "2026-12-01" },
      wranglerEnv: "staging",
    });
    writeFileSync(
      join(rootDir, "wrangler.json"),
      JSON.stringify({
        name: "app",
        env: { staging: { compatibility_date: "2026-10-01" } },
      })
    );
    const runnerDeps = await resolveRunnerDeps(nitro, "miniflare");
    expect(runnerDeps.compatibilityDate).toBeUndefined();
  });

  it("allows miniflare v4 and v5 in deps manifest", () => {
    expect(satisfies("4.20260730.0", deps.miniflare.version)).toBe(true);
    expect(satisfies("5.20261208.1", deps.miniflare.version)).toBe(true);
  });
});
