import type { UnwasmPluginOptions } from "unwasm/plugin";
import type { Plugin as VitePlugin } from "vite";
import type { NitroPluginContext } from "./types.ts";
import { unwasm } from "unwasm/plugin";
import { unwasmOptions } from "../../dev/workerd-wasm.ts";

// `.wasm` imports with a query handled by Vite (`?url`, `?init`, ...) are left to it
const WASM_RE = /\.wasm(?:\?module)?$/i;
const VITE_WASM_QUERY_RE = /\.wasm\?(?!module$)/i;

const EXTERNAL_PREFIX = "nitro-service-wasm:";
const EXTERNAL_RE = /^nitro-service-wasm:/;

/**
 * Handles `.wasm` imports of the service environments like the ones of the nitro environment (#5150).
 *
 * In production, they are external in the output of the services, which is bundled by the nitro
 * environment: `unwasm` generates the bindings there, only once.
 */
export function nitroServiceWasm(ctx: NitroPluginContext): VitePlugin {
  return {
    name: "nitro:service-wasm",
    apply: (_config, configEnv) => !configEnv.isPreview,
    applyToEnvironment(env) {
      if (!ctx.nitro || ctx.nitro.options.wasm === false) {
        return false;
      }
      const { dev } = ctx.nitro.options;
      if (env.name === "nitro") {
        return !dev && resolveServiceWasm();
      }
      if (!ctx.services[env.name]) {
        return false;
      }
      return dev ? devUnwasm(unwasmOptions(ctx.nitro)) : externalizeWasm();
    },
  };
}

function devUnwasm(options: UnwasmPluginOptions): VitePlugin {
  const plugin = unwasm(options) as any;
  for (const hook of ["resolveId", "load", "transform"]) {
    const { id } = plugin[hook].filter;
    plugin[hook].filter = { id: { include: id, exclude: VITE_WASM_QUERY_RE } };
  }
  return plugin;
}

// Packages can export a wasm file by a bare name (`shiki/wasm`), only known once resolved. So the
// loaded module is replaced, instead of making its imports external.
function externalizeWasm(): VitePlugin {
  return {
    name: "nitro:service-wasm-external",
    resolveId: {
      order: "pre",
      filter: { id: EXTERNAL_RE },
      handler: (id) => ({ id, external: true }),
    },
    load: {
      order: "pre",
      filter: { id: WASM_RE },
      handler(id) {
        const source = JSON.stringify(EXTERNAL_PREFIX + id);
        return `export * from ${source};\nexport { default } from ${source};`;
      },
    },
  };
}

function resolveServiceWasm(): VitePlugin {
  return {
    name: "nitro:service-wasm-resolve",
    resolveId: {
      order: "pre",
      filter: { id: EXTERNAL_RE },
      handler: (id) => ({ id: id.slice(EXTERNAL_PREFIX.length) }),
    },
  };
}
