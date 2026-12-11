import type { RunnerName } from "env-runner";
import type { MiniflareEnvRunnerOptions } from "env-runner/runners/miniflare";
import type { Nitro } from "nitro/types";
import type { WranglerConfig } from "../presets/cloudflare/types.ts";

import { pathToFileURL } from "node:url";
import { resolveModulePath } from "exsolve";
import { resolve } from "pathe";
import { findNearestFile } from "pkg-types";
import { readWranglerConfig } from "../presets/cloudflare/utils.ts";
import { ensureDep } from "../utils/dep.ts";

type MiniflareRunnerDeps = Pick<
  MiniflareEnvRunnerOptions,
  | "miniflare"
  | "wranglerModule"
  | "wrangler"
  | "wranglerConfigPath"
  | "wranglerEnv"
  | "compatibilityDate"
  | "miniflareOptions"
  | "crossws"
>;

/**
 * Resolve the platform packages a dev runner needs from the user project.
 *
 * Runners do not import these packages themselves: each one is passed as an
 * explicit option so the version installed next to the app is the version that
 * runs. Unresolved entries are left out and the runner falls back to its own
 * optional import (or a degraded mode).
 */
export async function resolveRunnerDeps(
  nitro: Nitro,
  runner: RunnerName
): Promise<Record<string, unknown>> {
  switch (runner) {
    case "miniflare": {
      return resolveMiniflareDeps(nitro);
    }
    case "netlify": {
      // `@netlify/runtime` is instantiated inside the worker thread, so it can
      // only be handed over as a specifier, never as an imported module.
      return { netlifyRuntime: _resolve("@netlify/runtime", nitro.options.rootDir) };
    }
    default: {
      return {};
    }
  }
}

async function resolveMiniflareDeps(nitro: Nitro): Promise<MiniflareRunnerDeps> {
  const { rootDir } = nitro.options;
  const miniflare = await ensureDep({
    id: "miniflare",
    dir: rootDir,
    deps: nitro.options.deps,
  });
  const inline = nitro.options.cloudflare?.wrangler;
  const wranglerEnv = nitro.options.cloudflare?.wranglerEnv;
  const { configPath, config: userConfig } = await readWranglerConfig(nitro).catch(async () => ({
    configPath: await findNearestFile(["wrangler.json", "wrangler.jsonc", "wrangler.toml"], {
      startingFrom: rootDir,
    }).catch(() => undefined),
    config: undefined,
  }));
  const envName = wranglerEnv ?? process.env.CLOUDFLARE_ENV;
  const hasWranglerCompatDate =
    _hasWranglerCompatDate(inline, envName) || _hasWranglerCompatDate(userConfig, envName);
  const compatibilityDate = hasWranglerCompatDate
    ? undefined
    : nitro.options.compatibilityDate?.cloudflare ||
      nitro.options.compatibilityDate?.default ||
      "latest";
  return {
    miniflare: miniflare ? pathToFileURL(miniflare) : undefined,
    // Optional: without it, a built-in minimal reader handles plain JSON
    // wrangler configs and inline objects.
    wranglerModule: _resolve("wrangler", rootDir),
    wrangler: inline && Object.keys(inline).length > 0 ? inline : Boolean(configPath),
    wranglerConfigPath: configPath,
    wranglerEnv,
    compatibilityDate,
    miniflareOptions: {
      defaultPersistRoot: resolve(rootDir, ".wrangler/state/v3"),
      // The dev bundle uses `node:fs` and `process.on` (default on in workerd from 2025-09-01 / 2025-09-15)
      compatibilityFlags: ["enable_nodejs_fs_module", "enable_nodejs_process_v2"],
    },
    // WebSocket upgrades go to the same Durable Object as with the `cloudflare-module` entry
    // when its binding is declared (`presets/cloudflare/runtime/_durable.ts`)
    crossws: { bindingName: "$DurableObject", instanceName: "server" },
  };
}

function _hasWranglerCompatDate(config: WranglerConfig | undefined, env?: string): boolean {
  if (!config) {
    return false;
  }
  if (typeof config.compatibility_date === "string" && config.compatibility_date) {
    return true;
  }
  const envConfig = env ? config.env?.[env] : undefined;
  return Boolean(
    envConfig && typeof envConfig.compatibility_date === "string" && envConfig.compatibility_date
  );
}

function _resolve(id: string, dir: string): URL | undefined {
  const path = resolveModulePath(id, { from: [dir, import.meta.url], try: true });
  return path ? pathToFileURL(path) : undefined;
}
