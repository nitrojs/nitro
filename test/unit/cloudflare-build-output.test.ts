import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { isBun } from "std-env";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadBuildOutputConfig,
  resolveBuildOutputConfig,
} from "../../src/presets/cloudflare/build-output-config.ts";

const roots: string[] = [];

async function resolveConfig(nitro: any) {
  await loadBuildOutputConfig(nitro);
  return resolveBuildOutputConfig(nitro);
}

function createNitroStub(
  overrides: {
    static?: boolean;
    compatibilityDate?: string;
    mode?: string;
    viteMode?: string;
    envName?: string;
    websocket?: boolean;
    config?: string;
    files?: Record<string, string>;
  } = {}
) {
  const root = mkdtempSync(join(tmpdir(), "nitro-cf-build-output-"));
  roots.push(root);
  if (overrides.config) {
    writeFileSync(join(root, "cloudflare.config.ts"), overrides.config);
  }
  for (const [file, contents] of Object.entries(overrides.files || {})) {
    writeFileSync(join(root, file), contents);
  }
  return {
    options: {
      static: overrides.static ?? false,
      rootDir: root,
      workspaceDir: root,
      compatibilityDate: {
        cloudflare: overrides.compatibilityDate ?? "2025-10-24",
        default: overrides.compatibilityDate ?? "2025-10-24",
      },
      cloudflare: { nodeCompat: true, mode: overrides.mode },
      _vite: overrides.viteMode ? { mode: overrides.viteMode } : undefined,
      envName: overrides.envName,
      experimental: { tasks: true },
      features: { websocket: overrides.websocket },
      scheduledTasks: { "* * * * *": "test" },
    },
    logger: { info: vi.fn(), warn: vi.fn() },
  } as any;
}

const modeConfig = /* ts */ `
export default ({ mode, isPreview }: { mode?: string; isPreview: boolean }) => ({
  accountId: "acc-123",
  worker: {
    name: "app-" + (mode ?? "none") + (isPreview ? "-preview" : ""),
    compatibilityDate: "2025-01-01",
  },
});
`;

// `@cloudflare/config` does not load `cloudflare.config.ts` on Bun
const itWithConfig = it.skipIf(isBun);

describe("resolveBuildOutputConfig (cloudflare)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses Nitro defaults without `cloudflare.config.ts`", async () => {
    const nitro = createNitroStub();
    const { settings, buildContext, worker } = await resolveConfig(nitro);
    expect(settings).toEqual({});
    expect(buildContext).toEqual({ isPreview: false, mode: undefined });
    expect(worker).toEqual({
      name: expect.any(String),
      compatibilityDate: "2025-10-24",
      env: { ASSETS: { type: "assets" } },
      triggers: [{ type: "scheduled", schedule: "* * * * *" }],
    });
  });

  it("does not add the `nodejs_compat` flag", async () => {
    const nitro = createNitroStub({ compatibilityDate: "2025-01-01" });
    const { worker } = await resolveConfig(nitro);
    expect(worker.compatibilityFlags).toBeUndefined();
  });

  itWithConfig("evaluates `cloudflare.config.ts` with the build context", async () => {
    vi.stubEnv("CLOUDFLARE_PREVIEW_BUILD", "true");
    const nitro = createNitroStub({ config: modeConfig, viteMode: "production" });
    const { settings, buildContext, worker } = await resolveConfig(nitro);
    expect(settings).toEqual({ accountId: "acc-123" });
    expect(buildContext).toEqual({ isPreview: true, mode: "production" });
    expect(worker.name).toBe("app-production-preview");
  });

  itWithConfig("falls back to the environment name for the mode", async () => {
    const { buildContext } = await resolveConfig(
      createNitroStub({ config: modeConfig, envName: "staging" })
    );
    expect(buildContext.mode).toBe("staging");
    const withVite = await resolveConfig(
      createNitroStub({ config: modeConfig, envName: "production", viteMode: "preview" })
    );
    expect(withVite.buildContext.mode).toBe("preview");
  });

  itWithConfig("resolves the mode from the option, then Vite", async () => {
    const fromVite = await resolveConfig(
      createNitroStub({ config: modeConfig, viteMode: "production" })
    );
    expect(fromVite.worker.name).toBe("app-production");

    const fromOption = await resolveConfig(
      createNitroStub({ config: modeConfig, viteMode: "production", mode: "qa" })
    );
    expect(fromOption.buildContext.mode).toBe("qa");
    expect(fromOption.worker.name).toBe("app-qa");
  });

  itWithConfig("merges Nitro additions into the user config", async () => {
    const nitro = createNitroStub({
      config: /* ts */ `export default {
        worker: {
          name: "app",
          compatibilityDate: "2025-01-01",
          entrypoint: "./server.ts",
          compatibilityFlags: ["nodejs_als"],
          env: { STATIC: { type: "assets" }, KV: { type: "kv", id: "abc" } },
          triggers: [{ type: "scheduled", schedule: "* * * * *" }],
        },
      };`,
    });
    const { worker } = await resolveConfig(nitro);
    expect(worker).toEqual({
      name: "app",
      compatibilityDate: "2025-01-01",
      compatibilityFlags: ["nodejs_als"],
      env: { STATIC: { type: "assets" }, KV: { type: "kv", id: "abc" } },
      triggers: [{ type: "scheduled", schedule: "* * * * *" }],
    });
    expect(nitro.logger.warn).toHaveBeenCalledWith(expect.stringContaining("`entrypoint`"));
  });

  it("applies Nitro additions with the options updated after loading (e.g. by modules)", async () => {
    const nitro = createNitroStub();
    await loadBuildOutputConfig(nitro);
    nitro.options.scheduledTasks["0 0 * * *"] = "nightly";
    const { worker } = resolveBuildOutputConfig(nitro);
    expect(worker.triggers).toEqual([
      { type: "scheduled", schedule: "* * * * *" },
      { type: "scheduled", schedule: "0 0 * * *" },
    ]);
  });

  it("does not bind assets or add triggers for static builds", async () => {
    const { worker } = await resolveConfig(createNitroStub({ static: true }));
    expect(worker.env).toBeUndefined();
    expect(worker.triggers).toBeUndefined();
  });

  it("requires `cf` 1.0 or later", async () => {
    const nitro = createNitroStub();
    const pkgDir = join(nitro.options.rootDir, "vendor/config");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({ name: "@cloudflare/config", version: "0.30.0", exports: "./index.mjs" })
    );
    writeFileSync(join(pkgDir, "index.mjs"), "export const OutputRootConfigSchema = {};");
    nitro.options.deps = { paths: { "@cloudflare/config": pkgDir } };
    await expect(resolveConfig(nitro)).rejects.toThrow(/Update `cf` to version 1\.0 or later/);
  });

  itWithConfig("throws for an invalid `cloudflare.config.ts`", async () => {
    const nitro = createNitroStub({ config: `export default { worker: { name: "app" } };` });
    await expect(resolveConfig(nitro)).rejects.toThrow(
      /Invalid `cloudflare\.config\.ts`:\n[\s\S]*compatibilityDate/
    );
  });

  itWithConfig("requires an export for the Durable Objects of the Worker", async () => {
    const config = (exports: string) => /* ts */ `
      export default {
        worker: {
          name: "app",
          compatibilityDate: "2025-01-01",
          env: {
            $DurableObject: { type: "durable-object", worker: "app", exportName: "$DurableObject" },
            OTHER: { type: "durable-object", worker: "other-app", exportName: "Other" },
          },
          ${exports}
        },
      };
    `;
    await expect(resolveConfig(createNitroStub({ config: config("") }))).rejects.toThrow(
      "`env.$DurableObject` in `cloudflare.config.ts` binds the Durable Object `$DurableObject` of this Worker, but it is not declared in `exports`"
    );
    const { worker } = await resolveConfig(
      createNitroStub({
        config: config(
          `exports: { $DurableObject: { type: "durable-object", storage: "sqlite" } },`
        ),
      })
    );
    expect(worker.exports).toEqual({
      $DurableObject: { type: "durable-object", storage: "sqlite" },
    });
  });

  it("declares the `$DurableObject` of the Worker entry for WebSockets", async () => {
    const { worker } = await resolveConfig(createNitroStub({ websocket: true }));
    expect(worker.env?.$DurableObject).toEqual({
      type: "durable-object",
      worker: worker.name,
      exportName: "$DurableObject",
    });
    expect(worker.exports).toEqual({
      $DurableObject: { type: "durable-object", storage: "sqlite" },
    });

    const withoutWebSocket = await resolveConfig(createNitroStub());
    expect(withoutWebSocket.worker.exports).toBeUndefined();
    expect(withoutWebSocket.worker.env?.$DurableObject).toBeUndefined();
  });

  itWithConfig("keeps a `$DurableObject` declared in `cloudflare.config.ts`", async () => {
    const { worker } = await resolveConfig(
      createNitroStub({
        websocket: true,
        config: /* ts */ `
          export default {
            worker: {
              name: "app",
              compatibilityDate: "2025-01-01",
              exports: { $DurableObject: { type: "durable-object", state: "deleted" } },
            },
          };
        `,
      })
    );
    expect(worker.exports).toEqual({
      $DurableObject: { type: "durable-object", state: "deleted" },
    });
    expect(worker.env?.$DurableObject).toBeUndefined();
  });

  it("warns that Wrangler config is ignored", async () => {
    const nitro = createNitroStub({ files: { "wrangler.json": "{}" } });
    await resolveConfig(nitro);
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("Wrangler config in `wrangler.json` is ignored")
    );
  });
});
