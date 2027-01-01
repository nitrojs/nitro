import type { Plugin } from "rollup";
import type { DenoExternalsOptions } from "nitro/types";

import { readFileSync } from "node:fs";
import { isAbsolute } from "pathe";
import { getPackageScope, resolveModulePath } from "exsolve";
import valid from "semver/functions/valid.js";
import validRange from "semver/ranges/valid.js";
import satisfies from "semver/functions/satisfies.js";

export function denoExternals(
  opts: DenoExternalsOptions & { rootDir: string; conditions?: string[] }
): Plugin {
  const cache = new Map<string, string>();

  return {
    name: "nitro:deno-externals",
    resolveId: {
      order: "pre",
      handler(id, importer) {
        const denoId = isDenoSpecifier(id)
          ? id
          : opts.packages?.some((name) => id === name || id.startsWith(`${name}/`))
            ? `npm:${id}`
            : undefined;
        if (!denoId) {
          return null;
        }
        if (!opts.resolveInstalledVersions) {
          return { id: denoId, external: true, resolvedBy: "nitro:deno-externals" };
        }
        const from = importer && isAbsolute(importer) ? importer : opts.rootDir;
        const cacheKey = `${from}\0${denoId}`;
        let resolvedId = cache.get(cacheKey);
        if (!resolvedId) {
          resolvedId = resolveInstalledVersion(denoId, from, opts.conditions);
          cache.set(cacheKey, resolvedId);
        }
        return { id: resolvedId, external: true, resolvedBy: "nitro:deno-externals" };
      },
    },
  };
}

function resolveInstalledVersion(id: string, from: string, conditions?: string[]): string {
  const specifier = parseDenoSpecifier(id);
  if (!specifier || (specifier.range && valid(specifier.range))) {
    return id;
  }
  const { protocol, name, range, subpath } = specifier;
  const version = findInstalledVersion(`${name}${subpath}`, from, conditions);
  if (!version || (range && (!validRange(range) || !satisfies(version, range)))) {
    return id;
  }
  return `${protocol}:${name}@${version}${subpath}`;
}

function findInstalledVersion(id: string, from: string, conditions?: string[]): string | undefined {
  const resolveOptions = {
    try: true,
    from,
    conditions: [...(conditions || []), "import", "default"],
  };
  const name = packageName(id);
  const packageJSONPath = resolveModulePath(`${name}/package.json`, resolveOptions);
  let resolved: string | undefined = packageJSONPath;
  if (!resolved) {
    const entry = resolveModulePath(id, resolveOptions);
    resolved = entry ? getPackageScope(entry)?.packageJSONPath : undefined;
  }
  if (!resolved) {
    return;
  }
  try {
    const pkg = JSON.parse(readFileSync(resolved, "utf8")) as { name?: string; version?: string };
    return pkg.name === name && pkg.version && valid(pkg.version) ? pkg.version : undefined;
  } catch {
    return;
  }
}

function parseDenoSpecifier(
  id: string
): { protocol: "npm" | "jsr"; name: string; range?: string; subpath: string } | undefined {
  const match = DENO_SPECIFIER_RE.exec(id);
  if (!match?.groups) {
    return;
  }
  const { protocol, name, range, subpath } = match.groups;
  return { protocol: protocol as "npm" | "jsr", name: name!, range, subpath: subpath || "" };
}

function packageName(id: string): string {
  return id.startsWith("@") ? id.split("/", 2).join("/") : id.split("/", 1)[0]!;
}

function isDenoSpecifier(id: string): boolean {
  return /^(?:npm|jsr):/.test(id);
}

const DENO_SPECIFIER_RE =
  /^(?<protocol>npm|jsr):(?<name>@[^/]+\/[^/@]+|[^/@]+)(?:@(?<range>[^/]+))?(?<subpath>\/.*)?$/;
