import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "pathe";

export const WRANGLER_CONFIG_FILES = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"] as const;

/** Written to `rootDir` in dev. Can hold secrets of the inline config, so it must never be served. */
export const MERGED_WRANGLER_CONFIG_FILE = ".nitro-wrangler.json";

/** Find a Wrangler config file directly inside `dir` (does not walk parent directories). */
export async function findWranglerConfig(dir: string): Promise<string | undefined> {
  for (const file of WRANGLER_CONFIG_FILES) {
    const configPath = join(dir, file);
    if (
      await stat(configPath).then(
        (s) => s.isFile(),
        () => false
      )
    ) {
      return configPath;
    }
  }
}

/** Check whether any strict ancestor directory of `dir` contains a Wrangler config file. */
export async function hasParentWranglerConfig(dir: string): Promise<boolean> {
  let current = resolve(dir);
  for (;;) {
    const parent = dirname(current);
    if (parent === current) {
      return false;
    }
    if (await findWranglerConfig(parent)) {
      return true;
    }
    current = parent;
  }
}
