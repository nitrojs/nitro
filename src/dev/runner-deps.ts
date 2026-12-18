import type { RunnerName } from "env-runner";
import type { MiniflareEnvRunnerOptions } from "env-runner/runners/miniflare";
import type { Nitro } from "nitro/types";

import { pathToFileURL } from "node:url";
import { resolveModulePath } from "exsolve";
import { resolve } from "pathe";
import { findNearestFile } from "pkg-types";
import { ensureDep } from "../utils/dep.ts";
import { loadDevWranglerConfig } from "../presets/cloudflare/build-output-config.ts";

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
  // `cloudflare.config.ts` replaces the Wrangler config (`cloudflare` preset)
  const cfConfig = await loadDevWranglerConfig(nitro);
  const inline = cfConfig || nitro.options.cloudflare?.wrangler;
  const configPath = cfConfig
    ? undefined
    : await findNearestFile(["wrangler.json", "wrangler.jsonc", "wrangler.toml"], {
        startingFrom: rootDir,
      }).catch(() => undefined);
  return {
    miniflare: miniflare ? pathToFileURL(miniflare) : undefined,
    // Optional: without it, a built-in minimal reader handles plain JSON
    // wrangler configs and inline objects.
    wranglerModule: _resolve("wrangler", rootDir),
    wrangler: inline && Object.keys(inline).length > 0 ? inline : Boolean(configPath),
    wranglerConfigPath: configPath,
    wranglerEnv: cfConfig ? undefined : nitro.options.cloudflare?.wranglerEnv,
    // The dev bundle imports Node.js built-ins that workerd only provides at recent dates
    compatibilityDate: "latest",
    miniflareOptions: {
      // Local state shared with `cf` and `@cloudflare/vite-plugin` (`cf` projects), else with `wrangler dev`
      defaultPersistRoot: resolve(
        rootDir,
        cfConfig ? ".cloudflare/state/v3" : ".wrangler/state/v3"
      ),
    },
    // WebSocket upgrades go to the same Durable Object as with the `cloudflare-module` entry
    // when its binding is declared (`presets/cloudflare/runtime/_durable.ts`)
    crossws: { bindingName: "$DurableObject", instanceName: "server" },
  };
}

function _resolve(id: string, dir: string): URL | undefined {
  const path = resolveModulePath(id, { from: [dir, import.meta.url], try: true });
  return path ? pathToFileURL(path) : undefined;
}
