import type { Nitro } from "nitro/types";
import type { WranglerConfig } from "../presets/cloudflare/types.ts";
import { readFile, stat } from "node:fs/promises";
import { parseJSONC, parseTOML } from "confbox";
import { createDefu, defu } from "defu";
import { dirname, extname, join, resolve } from "pathe";

export const WRANGLER_CONFIG_FILES = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"] as const;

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

// Wrangler accepts comments and trailing commas in both JSON formats
const parseWranglerJSON = (text: string) => parseJSONC(text, { allowTrailingComma: true });

const extensionParsers = {
  ".json": parseWranglerJSON,
  ".jsonc": parseWranglerJSON,
  ".toml": parseTOML,
} as const;

export async function readWranglerConfig(
  nitro: Nitro
): Promise<{ configPath?: string; config?: WranglerConfig }> {
  const configPath = await findWranglerConfig(nitro.options.rootDir);
  if (!configPath) {
    return {};
  }
  const userConfigText = await readFile(configPath, "utf8");
  const parser = extensionParsers[extname(configPath) as keyof typeof extensionParsers];
  if (!parser) {
    /* unreachable */
    throw new Error(`Unsupported config file format: ${configPath}`);
  }
  const config = parser(userConfigText) as WranglerConfig;
  return { configPath, config };
}

// Wrangler rejects two bindings with the same name, so binding lists are merged by
// `binding` (or by `name` when the entries use that key, as Durable Objects do) instead of
// concatenated: the first source's entry wins and the others fill its missing fields.
export const mergeWranglerConfig = createDefu((target, key, value) => {
  const current = target[key];
  if (!Array.isArray(value) || !Array.isArray(current)) {
    return false;
  }
  const entries = [...value, ...current];
  const idKey = entries.every((entry) => typeof entry?.binding === "string")
    ? "binding"
    : entries.every((entry) => typeof entry?.name === "string")
      ? "name"
      : undefined;
  if (!idKey) {
    return false;
  }
  const merged = new Map<string, Record<string, unknown>>();
  for (const entry of entries) {
    const id = entry[idKey] as string;
    const existing = merged.get(id);
    merged.set(id, existing ? defu(existing, entry) : entry);
  }
  target[key] = [...merged.values()] as typeof current;
  return true;
});
