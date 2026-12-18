import type { Plugin } from "rollup";
import { matchFilter } from "../_hook-filter.ts";

/**
 * Match the `id` filters of the plugin hooks in their handlers.
 *
 * Rollup 5 never matches ids with a `\0` (virtual modules) against `id` filters, unlike Rollup 4
 * and the other builders, so hooks filtering their own virtual modules would not run.
 * https://rollupjs.org/migration/#account-for-id-filters-skipping-virtual-modules
 */
export function virtualFilters(plugin: Plugin): Plugin {
  if (!plugin || typeof plugin !== "object") {
    return plugin;
  }
  const hooks: Record<string, unknown> = {};
  for (const name of ["resolveId", "load", "transform"] as const) {
    const hook = plugin[name] as FilteredHook | undefined;
    const filter = hook?.filter;
    if (!filter || Array.isArray(filter) || !filter.id) {
      continue;
    }
    const { id: idFilter, ...otherFilters } = filter;
    const { handler } = hook;
    const idIndex = name === "transform" ? 1 : 0;
    hooks[name] = {
      ...hook,
      filter: otherFilters,
      handler(this: unknown, ...args: any[]) {
        // Rollup 5 ids include the import attributes, filters match without them
        const id = (name !== "resolveId" && args[idIndex + 1]?.rawId) || args[idIndex];
        return matchFilter(idFilter, id) ? handler.apply(this, args) : undefined;
      },
    };
  }
  return Object.keys(hooks).length > 0 ? { ...plugin, ...hooks } : plugin;
}

type FilteredHook = {
  filter?: { id?: Parameters<typeof matchFilter>[0]; code?: unknown };
  handler: (...args: any[]) => any;
};
