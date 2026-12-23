import type { EnvRunnerPlugin } from "env-runner";
import type { Nitro } from "nitro/types";
import type { UnwasmPluginOptions } from "unwasm/plugin";

import { pathToFileURL } from "node:url";
import { unwasm } from "unwasm/plugin";

// The runner serves a wasm file imported with a query as a `WebAssembly.Module`
const MODULE_QUERY = "?module";

const MODULE_IMPORT_RE = /^(?:\/@id\/)?(file:\/\/.+\.wasm\?module)$/i;

/**
 * Options of the `unwasm` plugin.
 *
 * workerd only runs wasm loaded as a module, never compiled from bytes. In dev, the generated
 * bindings import the original file, which the runner loads as a module.
 */
export function unwasmOptions(nitro: Nitro): UnwasmPluginOptions {
  const options = nitro.options.wasm || {};
  if (!isWorkerdDev(nitro)) {
    return options;
  }
  return {
    ...options,
    esmImport: true,
    esmImportPath: (file) => pathToFileURL(file).href + MODULE_QUERY,
  };
}

/** File URL of a wasm import of the bindings, which Vite can wrap (`/@id/`). */
export function parseWasmModuleImport(id: string): string | undefined {
  return MODULE_IMPORT_RE.exec(id)?.[1];
}

/** Generates the `unwasm` bindings of the wasm files imported by modules workerd loads itself. */
export function workerdWasmPlugin(nitro: Nitro): EnvRunnerPlugin {
  const { load, transform } = unwasm({ ...unwasmOptions(nitro), silent: true }) as any;
  // `node_modules` needs a named include
  const filter = { id: [/\.wasm$/i, /[\\/]node_modules[\\/].*\.wasm$/i] };
  return {
    name: "nitro:workerd-wasm",
    load: { ...load, filter },
    transform: { ...transform, filter },
  };
}

export function isWorkerdDev(nitro: Nitro): boolean {
  const { dev, devServer } = nitro.options;
  return dev && (devServer?.runner || process.env.NITRO_DEV_RUNNER) === "miniflare";
}
