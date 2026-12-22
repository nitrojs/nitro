import type { Driver, Storage } from "unstorage";
import { expandEnv } from "./env-expansion.ts";

/**
 * Mount a driver after expanding env placeholders of its options.
 *
 * When a variable is not set, the mount is skipped with a warning: its keys use the parent mount
 * (in memory by default).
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
    console.warn(
      `[nitro] ${(error as Error).message} The mount is skipped: its keys use the parent mount (in memory by default).`
    );
    return;
  }
  storage.mount(base, driver(expanded));
}
