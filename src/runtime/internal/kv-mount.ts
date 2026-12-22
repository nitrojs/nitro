import type { Driver, Storage } from "unstorage";
import { expandEnv } from "./env-expansion.ts";

/**
 * Mount a driver after expanding env placeholders of its options.
 *
 * If the driver cannot be created (for example, a variable is not set), only operations on its
 * own mount throw. This includes prerendering: drivers given empty options can hang the build by
 * retrying to connect to a default host.
 */
export function mountKV(
  storage: Storage,
  base: string,
  driver: (options: any) => Driver,
  options: Record<string, unknown>
): void {
  let instance: Driver;
  try {
    instance = driver(expandEnv(options, `kv mount "${base}"`));
  } catch (error) {
    instance = unavailableDriver(error);
  }
  storage.mount(base, instance);
}

function unavailableDriver(error: unknown): Driver {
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
