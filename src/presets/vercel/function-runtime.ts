import fsp from "node:fs/promises";
import type { Nitro } from "nitro/types";
import { resolve } from "pathe";
import { readPackageJSON } from "pkg-types";
import type { VercelServerlessFunctionConfig } from "./types.ts";

// https://vercel.com/docs/functions/runtimes/node-js/node-js-versions
// https://github.com/vercel/vercel/blob/main/packages/build-utils/src/fs/node-version.ts
const SUPPORTED_NODE_VERSIONS = [22, 24, 26];

// --- vercel.json ---

// https://vercel.com/docs/project-configuration
// https://openapi.vercel.sh/vercel.json
export interface VercelConfig {
  bunVersion?: string;
}

export async function resolveVercelRuntime(nitro: Nitro) {
  // 1. Respect explicit runtime from nitro config
  let runtime: VercelServerlessFunctionConfig["runtime"] = nitro.options.vercel?.functions?.runtime;

  if (runtime) {
    // Already specified
    return runtime;
  }

  const engines = (await readPackageJSON(nitro.options.rootDir).catch(() => undefined))?.engines;
  const vercelConfig = await readVercelConfig(nitro.options.rootDir);

  // 2. engines in package.json, 3. bunVersion in vercel.json, 4. runtime used to build.
  // Same precedence as Vercel: with both engines set, bun also needs bunVersion.
  const useBun = engines?.node
    ? !!(engines.bun && vercelConfig.bunVersion)
    : !!(engines?.bun || vercelConfig.bunVersion || "Bun" in globalThis);

  if (useBun) {
    runtime = await getEnginesBunRuntime(engines?.bun || vercelConfig.bunVersion || "1.x", {
      source: engines?.bun ? "`engines.bun` in `package.json`" : "`bunVersion` in `vercel.json`",
    });
  } else {
    if (engines?.node && (engines.bun || vercelConfig.bunVersion)) {
      nitro.logger.warn(
        "Using Node.js because `engines.node` is set in `package.json`. To use Bun, set both `engines.bun` in `package.json` and `bunVersion` in `vercel.json`."
      );
    }

    // Newest supported Node.js version allowed by engines.node
    let usedNodeVersion = engines?.node ? await getEnginesNodeVersion(engines.node) : undefined;
    if (engines?.node && !usedNodeVersion) {
      nitro.logger.warn(
        `\`engines.node\` (\`${engines.node}\`) in \`package.json\` does not match a supported Vercel Node.js version (${SUPPORTED_NODE_VERSIONS.join(", ")}). Using the Node.js version of the build instead.`
      );
    }

    // Auto-detect runtime based on system Node.js version
    if (!usedNodeVersion) {
      const systemNodeVersion = getSystemNodeVersion();
      usedNodeVersion =
        SUPPORTED_NODE_VERSIONS.find((version) => version >= systemNodeVersion) ??
        SUPPORTED_NODE_VERSIONS.at(-1);
    }
    runtime = `nodejs${usedNodeVersion}.x`;
  }

  // Synchronize back to nitro config
  nitro.options.vercel ??= {} as any;
  nitro.options.vercel!.functions ??= {} as any;
  nitro.options.vercel!.functions!.runtime = runtime;

  return runtime;
}

export async function readVercelConfig(rootDir: string): Promise<VercelConfig> {
  const vercelConfigPath = resolve(rootDir, "vercel.json");
  const vercelConfig = await fsp
    .readFile(vercelConfigPath)
    .then((config) => JSON.parse(config.toString()))
    .catch(() => ({}));
  return vercelConfig as VercelConfig;
}

function getSystemNodeVersion() {
  const systemNodeVersion = Number.parseInt(process.versions.node.split(".")[0]);

  return Number.isNaN(systemNodeVersion) ? 22 : systemNodeVersion;
}

async function getEnginesNodeVersion(range: string) {
  const { default: validRange } = await import("semver/ranges/valid.js");
  if (!validRange(range)) {
    return;
  }
  const { default: intersects } = await import("semver/ranges/intersects.js");
  return SUPPORTED_NODE_VERSIONS.filter((version) => intersects(`${version}.x`, range)).at(-1);
}

async function getEnginesBunRuntime(range: string, opts: { source: string }) {
  const { default: validRange } = await import("semver/ranges/valid.js");
  const { default: intersects } = await import("semver/ranges/intersects.js");
  if (validRange(range)) {
    // Vercel requires an explicit opt-in to Bun minor versions.
    if (intersects("1.4.x", range) && !intersects("<1.4.0", range)) {
      return "bun1.4.x";
    }
    if (intersects("1.x", range)) {
      return "bun1.x";
    }
  }
  throw new Error(
    `Invalid Vercel Bun version \`${range}\` in ${opts.source}. Use a range that matches \`1.x\` or \`1.4.x\`.`
  );
}
