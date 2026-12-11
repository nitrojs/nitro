import { runtimeConfig } from "#nitro/virtual/runtime-config";

const envPlaceholderRx = /\{\{\s*([A-Z_a-z]\w*)\s*(?:(:?-)([^{}]*))?\}\}/g;

/**
 * Expand `{{VAR}}`, `{{VAR-default}}` (unset) and `{{VAR:-default}}` (unset or empty)
 * placeholders in strings, arrays and plain objects from `process.env`.
 *
 * Throws when a variable without a default is not set.
 * Disabled with `nitro.envExpansion: false` runtime config or `NITRO_ENV_EXPANSION=false`.
 */
export function expandEnv<T>(value: T, label: string): T {
  return _isEnabled() ? (_expand(value, label) as T) : value;
}

function _isEnabled(): boolean {
  const config = runtimeConfig.nitro?.envExpansion;
  if (typeof config === "boolean") {
    return config;
  }
  const env = globalThis.process?.env?.NITRO_ENV_EXPANSION;
  return env !== "false" && env !== "0";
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

function _expandString(value: string, label: string): string {
  if (!value.includes("{{")) {
    return value;
  }
  const env = globalThis.process?.env || {};
  return value.replace(envPlaceholderRx, (_, name: string, op?: string, fallback?: string) => {
    const envValue = env[name];
    if (envValue !== undefined && (op !== ":-" || envValue !== "")) {
      return envValue;
    }
    if (op) {
      return fallback!.trim();
    }
    throw new Error(
      `Environment variable \`${name}\` used in ${label} is not set. Set it, or provide a default with \`{{${name}:-default}}\`.`
    );
  });
}
