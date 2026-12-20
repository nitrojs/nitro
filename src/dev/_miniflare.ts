import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "pathe";
import type { Nitro } from "nitro/types";
import { readWranglerConfig } from "../presets/cloudflare/_wrangler-config.ts";

// The dev bundle imports `node:fs` (available from 2025-09-15) and uses `ctx.exports`
// (enabled by default from 2025-11-17).
export const DEV_MIN_COMPATIBILITY_DATE = "2025-11-17";
export const NEW_MODULE_REGISTRY_DEFAULT_DATE = "2026-11-17";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MINIFLARE_VERSION_RE = /^\d+\.(\d{4})(\d{2})(\d{2})\./;

interface CompatibilityLike {
  compatibility_date?: unknown;
  compatibility_flags?: unknown;
  env?: unknown;
}

export interface MiniflareCompatibility {
  compatibilityDate: string;
  compatibilityFlags?: ["legacy_module_registry"];
}

const warned = new WeakMap<Nitro, Set<string>>();

export async function resolveMiniflareCompatibility(
  nitro: Nitro,
  miniflareEntry?: string
): Promise<MiniflareCompatibility> {
  const envName = nitro.options.cloudflare?.wranglerEnv ?? process.env.CLOUDFLARE_ENV;
  const inlineCompat = selectWranglerCompatibility(
    nitro.options.cloudflare?.wrangler as CompatibilityLike | undefined,
    envName
  );

  let fileConfig: CompatibilityLike | undefined;
  try {
    fileConfig = (await readWranglerConfig(nitro)).config as CompatibilityLike | undefined;
  } catch {
    // Config load errors are reported by the env-runner itself.
  }
  const fileCompat = selectWranglerCompatibility(fileConfig, envName);

  let compatibilityDate = resolveMiniflareCompatibilityDate({
    inlineDate: inlineCompat.compatibilityDate,
    fileDate: fileCompat.compatibilityDate,
    nitroDate:
      nitro.options.compatibilityDate?.cloudflare || nitro.options.compatibilityDate?.default,
  });

  if (
    compatibilityDate !== "latest" &&
    isDateString(compatibilityDate) &&
    compatibilityDate < DEV_MIN_COMPATIBILITY_DATE
  ) {
    warnOnce(
      nitro,
      `old-date:${compatibilityDate}`,
      `[cloudflare] compatibility date "${compatibilityDate}" is older than the minimum supported by the Nitro dev bundle (${DEV_MIN_COMPATIBILITY_DATE}); using "${DEV_MIN_COMPATIBILITY_DATE}" instead. The dev bundle requires \`node:fs\` (>= 2025-09-15) and \`ctx.exports\` (>= 2025-11-17) from workerd.`
    );
    compatibilityDate = DEV_MIN_COMPATIBILITY_DATE;
  }

  const userFlags = unique([...fileCompat.compatibilityFlags, ...inlineCompat.compatibilityFlags]);
  const workerdDate = miniflareEntry
    ? parseMiniflareVersionDate(readMiniflareVersion(miniflareEntry))
    : undefined;
  const effectiveDate = effectiveWorkerdDate(compatibilityDate, workerdDate);

  let compatibilityFlags: ["legacy_module_registry"] | undefined;
  if (userFlags.includes("new_module_registry")) {
    // An explicit `new_module_registry` triggers the env-runner limitation at any date.
    warnOnce(
      nitro,
      "new-module-registry",
      `[cloudflare] \`new_module_registry\` is enabled, but the \`miniflare\` dev runner (env-runner 0.3.x) does not support it yet; \`legacy_module_registry\` is not added automatically because the flags are contradictory. Remove \`new_module_registry\` or use \`legacy_module_registry\` until env-runner supports it.`
    );
  } else if (
    effectiveDate &&
    effectiveDate >= NEW_MODULE_REGISTRY_DEFAULT_DATE &&
    workerdDate &&
    !userFlags.includes("legacy_module_registry")
  ) {
    // Temporary compatibility for env-runner 0.3.x, which does not support the new module
    // registry yet: remove once Nitro upgrades to an env-runner version with support.
    compatibilityFlags = ["legacy_module_registry"];
  }

  return { compatibilityDate, compatibilityFlags };
}

export function selectWranglerCompatibility(
  config: CompatibilityLike | undefined,
  envName?: string
): { compatibilityDate?: string; compatibilityFlags: string[] } {
  if (!config) {
    return { compatibilityFlags: [] };
  }
  const envs = isRecord(config.env) ? config.env : undefined;
  const envConfig = envName && envs && isRecord(envs[envName]) ? envs[envName] : undefined;
  const source = (envConfig ?? config) as CompatibilityLike;
  const rawFlags = source.compatibility_flags ?? config.compatibility_flags;
  return {
    compatibilityDate:
      stringOrUndefined(source.compatibility_date) ?? stringOrUndefined(config.compatibility_date),
    compatibilityFlags: Array.isArray(rawFlags)
      ? rawFlags.filter((flag): flag is string => typeof flag === "string")
      : [],
  };
}

export function resolveMiniflareCompatibilityDate(options: {
  inlineDate?: string;
  fileDate?: string;
  nitroDate?: string;
}): string {
  const wranglerDate = options.inlineDate || options.fileDate;
  if (wranglerDate) {
    return wranglerDate;
  }
  const nitroDate = options.nitroDate;
  if (!nitroDate || nitroDate === "latest" || !isDateString(nitroDate)) {
    return "latest";
  }
  return nitroDate >= todayDate() ? "latest" : nitroDate;
}

export function parseMiniflareVersionDate(version: string | undefined): string | undefined {
  if (!version) {
    return;
  }
  const match = MINIFLARE_VERSION_RE.exec(version);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}

export function effectiveWorkerdDate(
  requestedDate: string,
  workerdDate?: string
): string | undefined {
  if (requestedDate === "latest") {
    return workerdDate;
  }
  if (!isDateString(requestedDate)) {
    return;
  }
  if (!workerdDate) {
    return requestedDate;
  }
  return requestedDate < workerdDate ? requestedDate : workerdDate;
}

function readMiniflareVersion(entry: string): string | undefined {
  let dir = dirname(entry);
  for (let depth = 0; depth < 10; depth++) {
    const pkgPath = join(dir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
        if (pkg.name === "miniflare") {
          return typeof pkg.version === "string" ? pkg.version : undefined;
        }
      } catch {
        // Ignore unreadable or invalid package.json files
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
}

function warnOnce(nitro: Nitro, key: string, message: string) {
  let keys = warned.get(nitro);
  if (!keys) {
    keys = new Set();
    warned.set(nitro, keys);
  }
  if (keys.has(key)) {
    return;
  }
  keys.add(key);
  nitro.logger.warn(message);
}

function isDateString(value: string): boolean {
  return DATE_RE.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && !!value && !Array.isArray(value);
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function todayDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")}`;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}
