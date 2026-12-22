const envPlaceholderRx = /(\\*)(\{\{\s*([A-Z_a-z]\w*)\s*(?:(:?-)([^{}]*))?\}\})/g;

/**
 * Expand `{{VAR}}`, `{{VAR-default}}` (unset) and `{{VAR:-default}}` (unset or empty)
 * placeholders in strings, arrays and plain objects from `process.env`.
 *
 * Like in POSIX shells, a backslash escapes a placeholder (`\{{VAR}}`) or another backslash
 * before it (`\\{{VAR}}`).
 *
 * Throws when a variable without a default is not set. With `warn`, logs a warning and keeps the
 * placeholder instead.
 */
export function expandEnv<T>(value: T, label: string, opts: { warn?: boolean } = {}): T {
  return _expand(value, label, opts.warn) as T;
}

function _expand(value: unknown, label: string, warn?: boolean): unknown {
  if (typeof value === "string") {
    return _expandString(value, label, warn);
  }
  if (Array.isArray(value)) {
    return value.map((item) => _expand(item, label, warn));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, _expand(v, label, warn)]));
  }
  return value;
}

function _expandString(value: string, label: string, warn?: boolean): string {
  if (!value.includes("{{")) {
    return value;
  }
  const env = globalThis.process?.env || {};
  return value.replace(
    envPlaceholderRx,
    (_, slashes: string, placeholder: string, name: string, op?: string, fallback?: string) => {
      const prefix = slashes.slice(0, Math.floor(slashes.length / 2));
      if (slashes.length % 2 === 1) {
        return prefix + placeholder;
      }
      const envValue = env[name];
      if (envValue !== undefined && (op !== ":-" || envValue !== "")) {
        return prefix + envValue;
      }
      if (op) {
        return prefix + fallback!.trim();
      }
      const message = `Environment variable \`${name}\` used in ${label} is not set. Set it, or provide a default with \`{{${name}:-default}}\`.`;
      if (warn) {
        console.warn(`[nitro] ${message}`);
        return prefix + placeholder;
      }
      throw new Error(message);
    }
  );
}
