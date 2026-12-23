import type { RolldownPlugin } from "rolldown";
import { builtinModules, isBuiltin } from "node:module";
import type { BuildEnv } from "../env.ts";
import { escapeRegExp } from "../../utils/regex.ts";

// Bun lists its own modules as builtins, none of them with a `node:` id. `ws` and `undici` are npm
// packages, bundled like with Node, so the output does not depend on the runtime running the build.
const RUNTIME_BUILTINS = new Set(["bun", "undici", "ws"]);
const NPM_BUILTINS = new Set(["undici", "ws"]);

// Some builtins are only listed with a prefix (e.g. `node:sqlite`, or `bun:sqlite` with Bun)
export const builtins: string[] = builtinModules
  .filter((m) => !NPM_BUILTINS.has(m))
  .flatMap((m) => (m.includes(":") || RUNTIME_BUILTINS.has(m) ? [m] : [m, `node:${m}`]));

// Builtins that Node.js only loads by their `node:` id (`sqlite` and `test` are npm packages)
const PREFIX_ONLY_BUILTINS = new Set([
  "node:sea",
  "node:sqlite",
  "node:test",
  "node:test/reporters",
]);

/** Aliases each `node:` id to itself and, unless it only has a `node:` id, its bare id to it. */
export function builtinAliases(ids: readonly string[]): Record<string, string> {
  const aliases: Record<string, string> = {};
  for (const id of ids) {
    aliases[id] = id;
    if (!PREFIX_ONLY_BUILTINS.has(id)) {
      aliases[id.replace("node:", "")] = id;
    }
  }
  return aliases;
}

/** Whether `id` is a builtin module, excluding the ones only added by the runtime (e.g. `ws` with Bun). */
export function isNodeBuiltin(id: string): boolean {
  return isBuiltin(id) && !RUNTIME_BUILTINS.has(id);
}

const REQUIRE_PREFIX = "\0nitro-require-builtin:";

/**
 * Externalizes ids aliased to another `node:` id (e.g. `events` or `buffer/` to `node:events` or
 * `node:buffer`) with that id (Rolldown only resolves aliases to `node:` ids with the `node` platform).
 *
 * Without the `node` platform, Rolldown keeps a `require()` of an external builtin from CommonJS
 * as a runtime call (Deno has no global `require`, and workerd returns the module namespace). All
 * builtins and `env.external` ids are externalized here instead of with the `external` option
 * (checked before plugins). The `require()` of the `node:` modules the runtime provides
 * (`env.external`) is turned into an ESM import, the same way as Rolldown's
 * `esmExternalRequirePlugin`. Other ones are kept, so that a guarded `require()` of a module the
 * runtime lacks still fails only when called.
 */
export function builtinExternals(
  env: Pick<BuildEnv, "alias" | "external">,
  opts: { node: boolean }
): RolldownPlugin | false {
  const externals = new Map(
    Object.entries(env.alias).filter(([id, to]) => to !== id && to.startsWith("node:"))
  );
  const native = new Set<string>();
  if (!opts.node) {
    for (const id of builtins) {
      if (!env.alias[id] || env.alias[id] === id) {
        externals.set(id, id);
      }
    }
    for (const id of env.external) {
      externals.set(id, id);
      if (id.startsWith("node:")) {
        native.add(id);
      }
    }
  }
  if (externals.size === 0) {
    return false;
  }
  return {
    name: "nitro:builtins",
    // A user `external` would externalize them before `resolveId`
    options(options) {
      if (native.size > 0 && Array.isArray(options.external)) {
        options.external = options.external.filter(
          (id) => typeof id !== "string" || !native.has(externals.get(id)!)
        );
      }
    },
    resolveId: {
      order: "pre",
      filter: {
        id: new RegExp(`^(${[...externals.keys()].map((id) => escapeRegExp(id)).join("|")})$`),
      },
      handler(id, _importer, options) {
        const target = externals.get(id)!;
        if (options.kind === "require-call" && native.has(target)) {
          return REQUIRE_PREFIX + target;
        }
        return { id: target, external: true };
      },
    },
    load: {
      filter: { id: new RegExp(`^${escapeRegExp(REQUIRE_PREFIX)}`) },
      handler: (id) =>
        [
          `import * as m from ${JSON.stringify(id.slice(REQUIRE_PREFIX.length))};`,
          `module.exports = m.default;`,
        ].join("\n"),
    },
  };
}
