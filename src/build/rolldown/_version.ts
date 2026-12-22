import type { Nitro } from "nitro/types";

const _warned = new Set<string>();

/**
 * Warn (once per version) when a single-file bundle is built with rolldown < 1.5, which can
 * deadlock on circular imports with top-level await: https://github.com/rolldown/rolldown/pull/12147
 *
 * `update` is the package to update, as `vite` depends on its own `rolldown` version.
 */
export function warnOutdatedRolldown(
  nitro: Nitro,
  opts: { version: string | undefined; update: string }
): void {
  const [major, minor] = (opts.version || "").split(".").map(Number);
  if (
    !opts.version ||
    !(nitro.options.dev || nitro.options.inlineDynamicImports) ||
    !(major! < 1 || (major === 1 && minor! < 5)) ||
    _warned.has(opts.version)
  ) {
    return;
  }
  _warned.add(opts.version);
  nitro.logger.warn(
    `\`rolldown@${opts.version}\` can make the server hang on startup when top-level \`await\` is used within circular imports. Please update to ${opts.update} or later.`
  );
}
