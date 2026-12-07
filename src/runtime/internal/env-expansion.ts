import { runtimeConfig } from "#nitro/virtual/runtime-config";

const envPlaceholder = /\{\{\s*([A-Z_a-z]\w*)\s*\}\}/;
const envPlaceholderRx = new RegExp(envPlaceholder.source, "g");
const wholeEnvPlaceholderRx = new RegExp(`^${envPlaceholder.source}$`);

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
 * Expand `{{VAR}}` placeholders in driver options from `process.env` when env expansion is enabled.
 *
 * Options whose whole value is an unset variable are omitted, so the driver defaults apply.
 */
export function expandEnv<T>(options: T, label: string): T {
  if (isEnvExpansionEnabled()) {
    return _expand(options, label) as T;
  }
  if (envPlaceholder.test(JSON.stringify(options))) {
    console.warn(
      `[nitro] Options of ${label} contain \`{{VAR}}\` placeholders, but env expansion is disabled. Enable \`experimental.envExpansion\` to resolve them from the environment.`
    );
  }
  return options;
}

function _expand(value: unknown, label: string): unknown {
  if (typeof value === "string") {
    return value.includes("{{") ? _expandString(value, label) : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => _expand(item, label)).filter((item) => item !== undefined);
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key in value) {
      const expanded = _expand((value as Record<string, unknown>)[key], label);
      if (expanded !== undefined) {
        result[key] = expanded;
      }
    }
    return result;
  }
  return value;
}

function _expandString(value: string, label: string): string | undefined {
  const env = globalThis.process?.env || {};
  const whole = wholeEnvPlaceholderRx.exec(value);
  if (whole) {
    if (env[whole[1]!] === undefined) {
      _warnUnset(whole[1]!, label, "option is omitted");
    }
    return env[whole[1]!];
  }
  return value.replace(envPlaceholderRx, (_, name: string) => {
    if (env[name] === undefined) {
      _warnUnset(name, label, "replaced with an empty string");
      return "";
    }
    return env[name];
  });
}

function _warnUnset(name: string, label: string, outcome: string) {
  console.warn(
    `[nitro] Environment variable \`${name}\` used in ${label} is not set (${outcome}).`
  );
}

function _toBoolean(value: string | undefined) {
  return !!value && value !== "false" && value !== "0";
}
