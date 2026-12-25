import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { defineNitroPreset } from "../_utils/preset.ts";
import type { Nitro } from "nitro/types";
import {
  unenvCfExternals,
  unenvCfNodeCompat,
  unenvCfPrerender,
} from "../cloudflare/unenv/preset.ts";
import { cloudflareOutputRewrites } from "../cloudflare/output-plugins.ts";
import { extendEnv } from "../../build/env.ts";
import { join, resolve } from "pathe";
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
  let stagingDir: string | undefined;
  try {
    const zephyrAgent = await importDep({
      id: "zephyr-agent",
      dir: nitro.options.rootDir,
      deps: nitro.options.deps,
    });

    const { output, rootDir, baseURL } = nitro.options;
    const publicDir = resolve(output.dir, output.publicDir);
    if (nitro.options.static && baseURL !== "/") {
      stagingDir = await mkdtemp(join(tmpdir(), "nitro-zephyr-"));
      // Copied, as a parent of the public dir could hold files that must not be uploaded
      await cp(publicDir, join(stagingDir, baseURL), { recursive: true });
    }
    const { deploymentUrl } = await zephyrAgent.uploadOutputToZephyr({
      rootDir,
      baseURL,
      // Zephyr serves the assets of static (non SSR) deployments from the snapshot root
      ...(nitro.options.static
        ? { outputDir: stagingDir || publicDir, ssr: false }
        : { outputDir: output.dir, publicDir }),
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
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch((error) => {
        nitro.logger.warn(`[${LOGGER_TAG}] Could not remove \`${stagingDir}\`: ${error}`);
      });
    }
  }
}
