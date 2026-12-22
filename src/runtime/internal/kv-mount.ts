import type { Driver, Storage } from "unstorage";
import { expandEnv } from "./env-expansion.ts";

/**
 * Mount a driver after expanding env placeholders of its options.
 *
 * An unset variable only affects its own mount: operations on it throw, or fall back to the
 * parent mount (in memory by default) with a warning when prerendering.
 */
export function mountKV(
  storage: Storage,
  base: string,
  driver: (options: any) => Driver,
  options: Record<string, unknown>
): void {
  let expanded: Record<string, unknown>;
  try {
    expanded = expandEnv(options, `kv mount "${base}"`);
  } catch (error) {
    if (import.meta.prerender) {
      console.warn(`[nitro] ${(error as Error).message} The mount is skipped when prerendering.`);
      return;
    }
    storage.mount(base, unavailableDriver(error as Error));
    return;
  }
  storage.mount(base, driver(expanded));
}

function unavailableDriver(error: Error): Driver {
  const fail = () => {
    throw error;
  };
  return {
    name: "unavailable",
    hasItem: fail,
    getItem: fail,
    setItem: fail,
    removeItem: fail,
    getKeys: fail,
    clear: fail,
  };
}
