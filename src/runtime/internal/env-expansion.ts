const envPlaceholderRx = /\{\{\s*([A-Z_a-z]\w*)\s*(?:(:?-)([^{}]*))?\}\}/g;

/**
 * Expand `{{VAR}}`, `{{VAR-default}}` (unset) and `{{VAR:-default}}` (unset or empty)
 * placeholders in strings, arrays and plain objects from `process.env`.
 *
 * Throws when a variable without a default is not set.
 */
export function expandEnv<T>(value: T, label: string): T {
  if (typeof value === "string") {
    return _expandString(value, label) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => expandEnv(item, label)) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v, label)])) as T;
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
