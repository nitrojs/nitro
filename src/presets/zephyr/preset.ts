import { defineNitroPreset } from "../_utils/preset.ts";
import type { Nitro } from "nitro/types";
import {
  unenvCfExternals,
  unenvCfNodeCompat,
  unenvCfPrerender,
} from "../cloudflare/unenv/preset.ts";
import { cloudflareOutputRewrites } from "../cloudflare/output-plugins.ts";
import { getCFAssetsDir } from "../cloudflare/utils.ts";
import { extendEnv } from "../../build/env.ts";
import { resolve } from "pathe";
import { importDep } from "../../utils/dep.ts";

export type { ZephyrOptions as PresetOptions } from "./types.ts";
const LOGGER_TAG = "zephyr-nitro-preset";
const zephyr = defineNitroPreset(
  {
    extends: "base-worker",
    entry: "./zephyr/runtime/server",
    output: {
      publicDir: "{{ output.dir }}/client/{{ baseURL }}",
    },
    exportConditions: ["workerd", "worker"],
    minify: false,
    rollupConfig: {
      output: {
        format: "esm",
        exports: "named",
        inlineDynamicImports: false,
      },
      plugins: [cloudflareOutputRewrites()],
    },
    wasm: {
      lazy: false,
      esmImport: true,
    },
    commands: {
      deploy: deployToZephyr,
    },
    hooks: {
      "build:before": (nitro: Nitro) => {
        extendEnv(nitro, unenvCfExternals);
        extendEnv(nitro, unenvCfNodeCompat);
      },
      "prerender:init": (prerenderer) => {
        extendEnv(prerenderer, unenvCfPrerender);
      },
      compiled: async (nitro: Nitro) => {
        if (!nitro.options.zephyr?.deployOnBuild) {
          nitro.logger.info(
            `[${LOGGER_TAG}] Skipping Zephyr deploy on build (use \`nitro deploy\` or set \`zephyr.deployOnBuild\`).`
          );
          return;
        }
        await deployToZephyr(nitro);
      },
    },
  },
  {
    name: "zephyr" as const,
  }
);

export default [zephyr] as const;

// --- internal ---

const deployed = new WeakSet<Nitro>();

async function deployToZephyr(nitro: Nitro): Promise<void> {
  if (deployed.has(nitro)) {
    nitro.logger.info(`[${LOGGER_TAG}] Zephyr deployment already done during build.`);
    return;
  }
  try {
    const zephyrAgent = await importDep({
      id: "zephyr-agent",
      dir: nitro.options.rootDir,
      deps: nitro.options.deps,
    });

    const { output, rootDir, baseURL } = nitro.options;
    const { deploymentUrl } = await zephyrAgent.uploadOutputToZephyr({
      rootDir,
      baseURL,
      // Zephyr serves the assets of static (non SSR) deployments from the snapshot root
      ...(nitro.options.static
        ? { outputDir: resolve(output.dir, getCFAssetsDir(nitro)), ssr: false }
        : { outputDir: output.dir, publicDir: resolve(output.dir, output.publicDir) }),
    });
    if (deploymentUrl) {
      nitro.logger.success(`[${LOGGER_TAG}] Zephyr deployment succeeded: ${deploymentUrl}`);
    } else {
      nitro.logger.success(`[${LOGGER_TAG}] Zephyr deployment succeeded.`);
    }
    deployed.add(nitro);
  } catch (error) {
    if (error instanceof Error) {
      throw error;
    }
    throw new TypeError(`[${LOGGER_TAG}] ${String(error)}`);
  }
}
