import { existsSync, promises as fsp, readdirSync, realpathSync, statSync } from "node:fs";
import { glob } from "tinyglobby";
import { isDirectory, prettyPath } from "../utils/fs.ts";
import type { Nitro, NitroOptions } from "nitro/types";
import { join, relative, resolve } from "pathe";
import { withoutTrailingSlash } from "ufo";
import { compressPublicAssets } from "../utils/compress.ts";
import { addClientAssetsRouteRule } from "../config/resolvers/assets.ts";

const NEGATION_RE = /^(!?)(.*)$/;
const PARENT_DIR_GLOB_RE = /!?\.\.\//;

export async function scanUnprefixedPublicAssets(nitro: Nitro) {
  const scannedPaths: string[] = [];
  for (const asset of nitro.options.publicAssets) {
    if (asset.baseURL && asset.baseURL !== "/" && !asset.fallthrough) {
      // we can statically detect these without scanning
      continue;
    }
    const publicAssets = await globPublicAssets(nitro, asset);
    scannedPaths.push(...publicAssets.map((file) => join(asset.baseURL || "/", file)));
  }
  return scannedPaths;
}

export async function copyPublicAssets(nitro: Nitro) {
  if (nitro.options.noPublicDir) {
    return;
  }
  for (const asset of nitro.options.publicAssets) {
    const dstDir = join(nitro.options.output.publicDir, asset.baseURL!);
    const publicAssets = await globPublicAssets(nitro, asset);
    await Promise.all(
      publicAssets.map(async (file) => {
        const src = join(asset.dir, file);
        const dst = join(dstDir, file);
        if (!existsSync(dst)) {
          await fsp.cp(src, dst);
        }
      })
    );
  }
  if (nitro.options.compressPublicAssets) {
    await compressPublicAssets(nitro);
  }
  nitro.logger.success("Generated public " + prettyPath(nitro.options.output.publicDir));
}

/**
 * Serves a dir of hashed client assets (in the public output) as immutable, without fallthrough:
 * a missing (e.g. stale) asset gets a `no-store` 404 instead of reaching routes or the renderer.
 * A route rule setting its own `cache-control` (or `headers: false`) is kept.
 */
export function addClientAssetsDir(nitro: Nitro, base: string | undefined) {
  const baseURL = normalizeBase(base);
  const dir = join(nitro.options.output.publicDir, baseURL);
  if (baseURL === "/" || !existsSync(dir)) {
    return;
  }
  (nitro._clientAssetsDirs ??= new Set()).add(baseURL);
  const immutable = addClientAssetsRouteRule(nitro.options.routeRules, baseURL);
  if (immutable) {
    warnNonImmutableAssets(nitro, baseURL, dir);
  }
  if (!nitro.options.publicAssets.some((asset) => normalizeBase(asset.baseURL) === baseURL)) {
    nitro.options.publicAssets.push({
      dir,
      baseURL,
      fallthrough: false,
      maxAge: immutable ? 31536000 : 0,
    });
  }
}

export function recordOutputImmutable(
  nitro: Nitro,
  bundle: Record<string, { fileName: string; immutable?: boolean }>
) {
  for (const output of Object.values(bundle)) {
    if (typeof output.immutable !== "boolean") {
      continue;
    }
    const files = (nitro._assetsImmutable ??= new Map());
    const previous = files.get(output.fileName);
    files.set(
      output.fileName,
      previous === undefined ? output.immutable : previous && output.immutable
    );
  }
}

/** Files of a public asset directory (relative paths), without the ignored ones. */
export async function globPublicAssets(
  nitro: Nitro,
  asset: NitroOptions["publicAssets"][number]
): Promise<string[]> {
  if (!(await isDirectory(asset.dir))) {
    return [];
  }
  return glob(getIncludePatterns(nitro, asset.dir, asset.ignore), {
    cwd: asset.dir,
    absolute: false,
    dot: true,
  });
}

function getIncludePatterns(
  nitro: Nitro,
  assetDir: string,
  ignorePatterns: string[] | false = nitro.options.ignore
) {
  return [
    "**",
    ...(ignorePatterns || []).map((p) => {
      const [_, negation, pattern] = p.match(NEGATION_RE) || [];
      return (
        // Convert ignore to include patterns
        (negation ? "" : "!") +
        // Make non-glob patterns relative to publicAssetDir
        (pattern.startsWith("*")
          ? pattern
          : relative(assetDir, resolve(nitro.options.rootDir, pattern)))
      );
    }),
  ].filter((p) => !PARENT_DIR_GLOB_RE.test(p));
}

function normalizeBase(base: string = "/"): string {
  return withoutTrailingSlash(join("/", base));
}

const COMPRESSED_EXT_RE = /\.(?:gz|br|zst)$/;

function isFlaggedImmutable(flags: Map<string, boolean>, file: string): boolean {
  return (
    flags.get(file) === true ||
    (COMPRESSED_EXT_RE.test(file) && flags.get(file.replace(COMPRESSED_EXT_RE, "")) === true)
  );
}

function listFilesSync(dir: string, prefix: string, visited = new Set<string>()): string[] {
  const realDir = realpathSync(dir);
  if (visited.has(realDir)) {
    return [];
  }
  visited.add(realDir);
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesSync(full, `${rel}/`, visited));
    } else if (entry.isFile()) {
      files.push(rel);
    } else if (entry.isSymbolicLink()) {
      let target;
      try {
        target = statSync(full);
      } catch {
        continue;
      }
      if (target.isDirectory()) {
        files.push(...listFilesSync(full, `${rel}/`, visited));
      } else if (target.isFile()) {
        files.push(rel);
      }
    }
  }
  return files;
}

function warnNonImmutableAssets(nitro: Nitro, baseURL: string, dir: string) {
  const flags = nitro._assetsImmutable;
  if (!flags) {
    return;
  }
  const prefix = `${baseURL.slice(1)}/`;
  const nonImmutable = new Set<string>();
  for (const [file, immutable] of flags) {
    if (!immutable && file.startsWith(prefix) && !isFlaggedImmutable(flags, file)) {
      nonImmutable.add(file);
    }
  }
  for (const file of listFilesSync(dir, prefix)) {
    if (!isFlaggedImmutable(flags, file)) {
      nonImmutable.add(file);
    }
  }
  const files = [...nonImmutable].sort();
  if (files.length > 0) {
    nitro.logger.warn(
      `Client assets directory \`${baseURL}\` is cached as immutable but contains files that are not marked immutable by the bundler: ${files.map((file) => `\`${file}\``).join(", ")}. Use content-hashed file names (e.g. \`[hash]\`) or set a custom \`cache-control\` route rule for \`${baseURL}/**\`.`
    );
  }
}
