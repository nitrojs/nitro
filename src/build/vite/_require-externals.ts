import type { Plugin as VitePlugin, Rollup } from "vite";
import { isBuiltin } from "node:module";

const FACADE_PREFIX = "\0nitro-require-external:";
const LOADER_PREFIX = "nitro-require-external:";
const LOADER_VIRTUAL_PREFIX = "\0nitro-require-loader:";

/**
 * Service environments (e.g. SSR) keep their dependencies external, and Nitro bundles them in
 * its own build. A `require()` of one of them from bundled CommonJS would be emitted as a
 * runtime `createRequire()` call that the Nitro build cannot follow, leaving it unresolved (or
 * loading a second instance) at runtime.
 *
 * It is redirected to a facade that calls a loader imported from an external
 * `nitro-require-external:<id>` module. The Nitro build resolves that module, from the service
 * output, to a `require()` of the dependency it bundles: one instance is shared with its ESM
 * importers, and the dependency is only evaluated when the original `require()` runs.
 */
export function nitroRequireExternals(): VitePlugin {
  const loaders = new Map<string, { dep: string; resolved: Rollup.ResolvedId }>();
  return {
    name: "nitro:require-externals",
    apply: "build",
    applyToEnvironment: (env) => env.config.consumer === "server",

    resolveId: {
      order: "pre",
      // Bare specifiers and loader ids only (`kind` cannot be filtered natively)
      filter: { id: /^(?:[\w@][^:]*|nitro-require-external:.+)$/ },
      async handler(id, importer, options) {
        if (this.environment.name === "nitro") {
          if (importer?.startsWith(LOADER_VIRTUAL_PREFIX)) {
            return loaders.get(importer)?.resolved;
          }
          if (!id.startsWith(LOADER_PREFIX)) {
            return;
          }
          const dep = id.slice(LOADER_PREFIX.length);
          const loaderId = LOADER_VIRTUAL_PREFIX + dep;
          if (!loaders.has(loaderId)) {
            const resolved = await this.resolve(dep, importer, { skipSelf: true });
            if (!resolved) {
              return;
            }
            loaders.set(loaderId, { dep, resolved });
          }
          return loaderId;
        }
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
      filter: { id: /^\0nitro-require-(?:external|loader):/ },
      handler(id) {
        const loader = loaders.get(id);
        if (loader) {
          return `module.exports = () => require(${JSON.stringify(loader.dep)});`;
        }
        const source = JSON.stringify(LOADER_PREFIX + id.slice(FACADE_PREFIX.length));
        return [`import load from ${source};`, `module.exports = load();`].join("\n");
      },
    },
  };
}
