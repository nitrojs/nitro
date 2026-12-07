import type { Plugin as VitePlugin } from "vite";
import { isBuiltin } from "node:module";
import { REQUIRE_EXTERNAL_PREFIX } from "../plugins/require-external.ts";

const FACADE_PREFIX = "\0nitro-require-external:";

/**
 * Service environments (e.g. SSR) keep their dependencies external, and Nitro bundles them in
 * its own build. A `require()` of one of them from bundled CommonJS would be emitted as a
 * runtime `createRequire()` call that the Nitro build cannot follow, leaving it unresolved (or
 * loading a second instance) at runtime.
 *
 * It is redirected to a facade that calls a loader imported from an external
 * `nitro-require-external:<id>` module. The Nitro build (and the prerenderer) resolves that
 * module, from the service output, to a `require()` of the dependency it bundles (see
 * `plugins/require-external.ts`): one instance is shared with its ESM importers, and the
 * dependency is only evaluated when the original `require()` runs.
 */
export function nitroRequireExternals(): VitePlugin {
  return {
    name: "nitro:require-externals",
    apply: "build",
    applyToEnvironment: (env) => env.name !== "nitro" && env.config.consumer === "server",

    resolveId: {
      order: "pre",
      // Bare specifiers and loader ids only (`kind` cannot be filtered natively)
      filter: { id: /^(?:[\w@][^:]*|nitro-require-external:.+)$/ },
      async handler(id, importer, options) {
        if (importer?.startsWith(FACADE_PREFIX)) {
          return { id, external: true };
        }
        if (options.kind !== "require-call" || isBuiltin(id)) {
          return;
        }
        const resolved = await this.resolve(id, importer, { ...options, skipSelf: true });
        if (resolved?.external) {
          return FACADE_PREFIX + resolved.id;
        }
      },
    },

    load: {
      filter: { id: /^\0nitro-require-external:/ },
      handler(id) {
        const source = JSON.stringify(REQUIRE_EXTERNAL_PREFIX + id.slice(FACADE_PREFIX.length));
        return [`import load from ${source};`, `module.exports = load();`].join("\n");
      },
    },
  };
}
