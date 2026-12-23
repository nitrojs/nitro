import type { Plugin as VitePlugin } from "vite";
import type { NitroPluginContext } from "./types.ts";
import { normalizeAliases, resolveAlias } from "pathe/utils";

/**
 * Resolves server environment ids aliased to `node:` builtins (externalized when Vite cannot
 * resolve them). `resolveAlias` re-normalizes a plain alias map on each call, so the map is
 * normalized once per bundler config instead. The alias keys are only known after the plugin is
 * created, so the hook filter statically skips ids that are never aliased to a builtin (relative,
 * absolute and virtual ones), which are most of the ids of a server build.
 */
export function nitroServerAliases(ctx: NitroPluginContext): VitePlugin {
  let source: Record<string, string> | undefined;
  let aliases: Record<string, string> = {};
  return {
    name: "nitro:server-aliases",
    enforce: "pre",
    applyToEnvironment: (env) => env.name !== "client" && env.config?.consumer !== "client",

    resolveId: {
      filter: { id: { exclude: NON_ALIASED_ID_RE } },
      async handler(id, importer, options) {
        if (!ctx.bundlerConfig) {
          return;
        }
        if (source !== ctx.bundlerConfig.base.aliases) {
          source = ctx.bundlerConfig.base.aliases;
          aliases = normalizeAliases(source);
        }
        const resolved = resolveAlias(id, aliases);
        if (resolved !== id && resolved.startsWith("node:")) {
          return (
            (await this.resolve(resolved, importer, { ...options, skipSelf: true })) || {
              id: resolved,
              external: true,
            }
          );
        }
      },
    },
  };
}

const NON_ALIASED_ID_RE = /^(?:\.{0,2}\/|\0|[A-Za-z]:[\\/])/;
