import { runtimeConfig } from "#nitro/virtual/runtime-config";

const envPlaceholderRx = /\{\{\s*([A-Z_a-z]\w*)\s*(?:(:?-)([^{}]*))?\}\}/g;

/**
 * Whether `{{VAR}}` env expansion is enabled (`experimental.envExpansion` or `NITRO_ENV_EXPANSION`).
 *
 * Resolved once, before runtime config env overrides are applied.
 */
export function isEnvExpansionEnabled(): boolean {
  return ((isEnvExpansionEnabled as any)._cached ??= Boolean(
    runtimeConfig.nitro?.envExpansion ?? _toBoolean(globalThis.process?.env?.NITRO_ENV_EXPANSION)
  ));
}

/**
 * Expand env placeholders in a runtime config value.
 *
 * Placeholders of unset variables without a default are kept as-is.
 */
export function expandEnvString(value: string): string {
  return _expandString(value);
}

/**
 * Expand env placeholders in driver or connector options when env expansion is enabled.
 *
 * Throws when a variable without a default is not set.
 */
export function expandEnv<T>(options: T, label: string): T {
  if (isEnvExpansionEnabled()) {
    return _expand(options, label) as T;
  }
  if (JSON.stringify(options).search(envPlaceholderRx) >= 0) {
    console.warn(
      `[nitro] Options of ${label} contain \`{{VAR}}\` placeholders, but env expansion is disabled. Enable \`experimental.envExpansion\` to resolve them from the environment.`
    );
  }
  return options;
}

function _expand(value: unknown, label: string): unknown {
  if (typeof value === "string") {
    return _expandString(value, label);
  }
  if (Array.isArray(value)) {
    return value.map((item) => _expand(item, label));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, _expand(v, label)]));
  }
  return value;
}

// `{{VAR-default}}` applies when unset, `{{VAR:-default}}` when unset or empty (as in POSIX shells)
function _expandString(value: string, label?: string): string {
  if (!value.includes("{{")) {
    return value;
  }
  const env = globalThis.process?.env || {};
  return value.replace(envPlaceholderRx, (match, name: string, op?: string, fallback?: string) => {
    const envValue = env[name];
    if (envValue !== undefined && (op !== ":-" || envValue !== "")) {
      return envValue;
    }
    if (op) {
      return fallback!.trim();
    }
    if (label === undefined) {
      return match;
    }
    throw new Error(
      `Environment variable \`${name}\` used in ${label} is not set. Set it, or provide a default with \`{{${name}:-default}}\`.`
    );
  });
}

function _toBoolean(value: string | undefined) {
  return !!value && value !== "false" && value !== "0";
}
