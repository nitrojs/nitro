import { readFile } from "node:fs/promises";
import type { Nitro } from "nitro/types";
import { parseTOML, parseJSONC } from "confbox";
import { findNearestFile } from "pkg-types";
import { extname } from "pathe";
import type { WranglerConfig } from "./types.ts";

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
  const configPath = await findNearestFile(["wrangler.json", "wrangler.jsonc", "wrangler.toml"], {
    startingFrom: nitro.options.rootDir,
  }).catch(() => undefined);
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
