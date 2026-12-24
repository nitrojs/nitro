import type { EnvRunnerPluginOption, RunnerName } from "env-runner";
import type { MiniflareEnvRunnerOptions } from "env-runner/runners/miniflare";
import type { Nitro } from "nitro/types";

import { rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolveModulePath } from "exsolve";
import { join, resolve } from "pathe";
import { findWranglerConfig, MERGED_WRANGLER_CONFIG_FILE } from "../utils/wrangler.ts";
import { ensureDep } from "../utils/dep.ts";
import { workerdWasmPlugin } from "./workerd-wasm.ts";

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
  | "exportConditions"
  | "plugins"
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
): Promise<{ plugins?: EnvRunnerPluginOption[]; [option: string]: unknown }> {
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
  const hasInline = !!inline && Object.keys(inline).length > 0;
  const wranglerEnv = nitro.options.cloudflare?.wranglerEnv ?? process.env.CLOUDFLARE_ENV;
  const configPath = await findWranglerConfig(rootDir);
  // env-runner selects the environment in each config separately: merge them first, as the build does
  const mergedPath =
    configPath && hasInline && wranglerEnv ? await writeMergedWranglerConfig(nitro) : undefined;
  return {
    miniflare: miniflare ? pathToFileURL(miniflare) : undefined,
    // Optional: without it, a built-in minimal reader handles plain JSON
    // wrangler configs and inline objects.
    wranglerModule: _resolve("wrangler", rootDir),
    wrangler: mergedPath || (hasInline ? inline : Boolean(configPath)),
    wranglerConfigPath: mergedPath || configPath,
    wranglerEnv,
    // The dev bundle imports Node.js built-ins that workerd only provides at recent dates
    compatibilityDate: "latest",
    miniflareOptions: {
      defaultPersistRoot: resolve(rootDir, ".wrangler/state/v3"),
      ...nitro.options.cloudflare?.miniflareOptions,
    },
    exportConditions: workerdExternalConditions(nitro),
    plugins: nitro.options.wasm === false ? undefined : [workerdWasmPlugin(nitro)],
    // WebSocket upgrades go to the same Durable Object as with the `cloudflare-module` entry
    // when its binding is declared (`presets/cloudflare/runtime/_durable.ts`)
    crossws: { bindingName: "$DurableObject", instanceName: "server" },
  };
}

/** Conditions workerd resolves the imports of externalized dependencies with. */
export function workerdExternalConditions(nitro: Nitro): string[] {
  const conditions = (nitro.options.exportConditions || []).filter(
    (c) => c === "unwasm" || !/browser|wasm|module|^(?:node|development|production)$/.test(c)
  );
  return [...new Set(["workerd", "worker", ...conditions])];
}

function _resolve(id: string, dir: string): URL | undefined {
  const path = resolveModulePath(id, { from: [dir, import.meta.url], try: true });
  return path ? pathToFileURL(path) : undefined;
}

// Next to the user config, as Wrangler resolves `.dev.vars` and relative paths from its directory
async function writeMergedWranglerConfig(nitro: Nitro): Promise<string> {
  const { mergeWranglerConfig, readWranglerConfig } =
    await import("../presets/cloudflare/utils.ts");
  const { config = {} } = await readWranglerConfig(nitro);
  const path = join(nitro.options.rootDir, MERGED_WRANGLER_CONFIG_FILE);
  const merged = mergeWranglerConfig(nitro.options.cloudflare?.wrangler || {}, config);
  await writeFile(path, JSON.stringify(merged, null, 2));
  nitro.hooks?.hookOnce("close", () => rm(path, { force: true }));
  return path;
}
