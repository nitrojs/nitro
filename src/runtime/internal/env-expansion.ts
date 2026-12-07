import { runtimeConfig } from "#nitro/virtual/runtime-config";

const envPlaceholderRx = /\{\{\s*([A-Z_a-z]\w*)\s*(?:(:?-)([^{}]*))?\}\}/g;

/**
 * Expand `{{VAR}}`, `{{VAR-default}}` (unset) and `{{VAR:-default}}` (unset or empty)
 * placeholders in strings, arrays and plain objects from `process.env`.
 *
 * Throws when a variable without a default is not set.
 * Disabled with the `nitro.envExpansion: false` runtime config.
 */
export function expandEnv<T>(value: T, label: string): T {
  return runtimeConfig.nitro?.envExpansion === false ? value : (_expand(value, label) as T);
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
