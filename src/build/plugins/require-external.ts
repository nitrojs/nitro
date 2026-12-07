import type { Plugin, ResolvedId } from "rollup";
import { fileURLToPath } from "node:url";

/** External id the Vite service environments import to `require()` a dependency lazily. */
export const REQUIRE_EXTERNAL_PREFIX = "nitro-require-external:";

const LOADER_PREFIX = "\0nitro-require-loader:";

/**
 * Resolves a `nitro-require-external:<id>` import (emitted by the Vite service environments, see
 * `vite/_require-externals.ts`) to a function that calls `require("<id>")`, so the dependency is
 * resolved like any other import of the build and only evaluated when the function is called.
 */
export function requireExternal(): Plugin {
  const loaders = new Map<string, { dep: string; resolved: ResolvedId }>();
  return {
    name: "nitro:require-external",
    resolveId: {
      order: "pre",
      filter: { id: /^nitro-require-external:/ },
      async handler(id, importer) {
        // The `require()` of the loader itself
        if (importer?.startsWith(LOADER_PREFIX)) {
          return loaders.get(importer)?.resolved;
        }
        const dep = id.slice(REQUIRE_EXTERNAL_PREFIX.length);
        const loaderId = LOADER_PREFIX + dep;
        if (!loaders.has(loaderId)) {
          let resolved = await this.resolve(dep, importer, { skipSelf: true });
          if (!resolved) {
            return;
          }
          // `require()` does not accept URLs
          if (resolved.external && resolved.id.startsWith("file://")) {
            resolved = { ...resolved, id: fileURLToPath(resolved.id) };
          }
          loaders.set(loaderId, { dep, resolved });
        }
        return loaderId;
      },
    },
    load: {
      filter: { id: /^\0nitro-require-loader:/ },
      handler(id) {
        const loader = loaders.get(id);
        if (loader) {
          return `module.exports = () => require(${JSON.stringify(REQUIRE_EXTERNAL_PREFIX + loader.dep)});`;
        }
      },
    },
  };
}
