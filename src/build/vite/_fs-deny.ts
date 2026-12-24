import type { Nitro } from "nitro/types";
import { resolve } from "pathe";
import { MERGED_WRANGLER_CONFIG_FILE } from "../../utils/wrangler.ts";

/**
 * Default `server.fs.deny` of Vite, which a configured list replaces.
 *
 * @see https://vite.dev/config/server-options#server-fs-deny
 */
export const viteDefaultFsDeny: string[] = [
  ".env",
  ".env.*",
  "*.{crt,pem,key,p12,pfx,cer,der}",
  ".npmrc",
  ".yarnrc.yml",
  "**/.git/**",
];

/**
 * Output dirs of the built-in presets (relative to `rootDir`), which earlier builds may have left.
 *
 * Also denied in any directory, as Vite serves the whole workspace (other apps of a monorepo).
 */
const presetOutputDirs = [
  ".output",
  ".vercel/output",
  ".netlify/v1",
  ".amplify-hosting",
  ".edgeone",
  ".stormkit",
  ".zeabur/output",
  ".zerops/output",
  "dist/_worker.js",
];

/** Server bundles (dev, prerender and Vite services builds) and dev access approvals in `buildDir`. */
const buildOutputDirs = ["dev", "prerender", "vite/services", "dev-access"];

/** Default `buildDir` (relative to `rootDir`). */
const defaultBuildDir = "node_modules/.nitro";

/**
 * `server.fs.deny` patterns of the Vite dev server for the files Nitro generates (server build output
 * and the merged Wrangler config).
 *
 * They are not part of the sources the dev server serves through `/@fs`.
 * Vite's defaults are kept unless a deny list is configured (Vite then replaces them).
 */
export function resolveNitroFsDeny(nitro: Nitro, opts: { userDeny?: string[] } = {}): string[] {
  const { rootDir, buildDir, output, scanDirs } = nitro.options;
  const dirs = new Set(
    [
      ...presetOutputDirs.map((dir) => resolve(rootDir, dir)),
      ...buildOutputDirs.map((dir) => resolve(buildDir, dir)),
      output.dir,
      output.serverDir,
    ].map((dir) => resolve(dir))
  );
  // Never deny the project itself (e.g. with `output.dir: "."`)
  const keep = [rootDir, ...scanDirs].map((dir) => resolve(dir));
  const patterns = [...dirs]
    .filter((dir) => !keep.some((path) => path === dir || path.startsWith(`${dir}/`)))
    .map((dir) => `${escapeGlob(dir)}/**`);
  const anyDirs = [
    ...presetOutputDirs,
    ...buildOutputDirs.map((dir) => `${defaultBuildDir}/${dir}`),
  ].filter((dir) => !keep.some((path) => `${path}/`.includes(`/${dir}/`)));
  patterns.push(...anyDirs.map((dir) => `**/${dir}/**`), MERGED_WRANGLER_CONFIG_FILE);
  return opts.userDeny ? patterns : [...viteDefaultFsDeny, ...patterns];
}

function escapeGlob(path: string) {
  return path.replace(/[*?[\]{}()!+@|"'^$,\\]/g, "\\$&");
}
