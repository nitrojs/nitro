import { defineNitroPreset } from "../_utils/preset.ts";
import { writeFile } from "../_utils/fs.ts";
import type { Nitro } from "nitro/types";
import { join, resolve } from "pathe";
import { presetsDir } from "#nitro/meta";
import { unenvCfExternals, unenvCfPrerender } from "./unenv/preset.ts";
import { extendEnv } from "../../build/env.ts";
import {
  enableNodeCompat,
  writeWranglerConfig,
  writeCFRoutes,
  writeCFHeaders,
  writeCFPagesRedirects,
  moveCFRedirects,
} from "./utils.ts";
import { setupDevEntryExports, setupEntryExports } from "./entry-exports.ts";
import { cloudflareOutputRewrites } from "./output-plugins.ts";
import { setupBuildOutput, writeBuildOutput } from "./build-output.ts";
import { hasCloudflareConfig, warnIgnoredWranglerConfig } from "./build-output-config.ts";

export type { CloudflareOptions as PresetOptions } from "./types.ts";

const cloudflarePages = defineNitroPreset(
  {
    extends: "base-worker",
    entry: "./cloudflare/runtime/cloudflare-pages",
    exportConditions: ["workerd", "worker"],
    minify: false,
    commands: {
      preview: "npx wrangler --cwd ./ pages dev",
      deploy: "npx wrangler --cwd ./ pages deploy",
    },
    output: {
      dir: "{{ rootDir }}/dist",
      publicDir: "{{ output.dir }}/{{ baseURL }}",
      serverDir: "{{ output.dir }}/_worker.js",
    },
    alias: {
      // Hotfix: Cloudflare appends /index.html if mime is not found and things like ico are not in standard lite.js!
      // https://github.com/nitrojs/nitro/pull/933
      _mime: "mime/index.js",
    },
    wasm: {
      lazy: false,
      esmImport: true,
    },
    rollupConfig: {
      output: {
        entryFileNames: "index.js",
        format: "esm",
        inlineDynamicImports: false,
      },
      plugins: [cloudflareOutputRewrites()],
    },
    hooks: {
      "build:before": async (nitro) => {
        extendEnv(nitro, unenvCfExternals);
        await enableNodeCompat(nitro);
        setupEntryExports(nitro);
      },
      "prerender:init": (prerenderer) => {
        extendEnv(prerenderer, unenvCfPrerender);
      },
      async compiled(nitro: Nitro) {
        await writeWranglerConfig(nitro, "pages");
        await writeCFRoutes(nitro);
        await writeCFHeaders(nitro, "output");
        await writeCFPagesRedirects(nitro);
      },
    },
  },
  {
    name: "cloudflare-pages" as const,
    stdName: "cloudflare_pages",
  }
);

const cloudflarePagesStatic = defineNitroPreset(
  {
    extends: "static",
    output: {
      dir: "{{ rootDir }}/dist",
      publicDir: "{{ output.dir }}/{{ baseURL }}",
    },
    commands: {
      preview: "npx wrangler --cwd ./ pages dev",
      deploy: "npx wrangler --cwd ./ pages deploy",
    },
    hooks: {
      async compiled(nitro: Nitro) {
        await writeCFHeaders(nitro, "output");
        await writeCFPagesRedirects(nitro);
      },
    },
  },
  {
    name: "cloudflare-pages-static" as const,
    stdName: "cloudflare_pages",

    static: true,
  }
);

export const cloudflareDev = defineNitroPreset(
  {
    extends: "nitro-dev",
    devServer: {
      runner: "miniflare",
    },
    hooks: {
      "build:before": async (nitro) => {
        if (nitro.options.devServer.runner === "miniflare") {
          await setupMiniflareDev(nitro);
        }
      },
    },
  },
  {
    name: "cloudflare-dev" as const,
    aliases: ["cloudflare", "cloudflare-module", "cloudflare-durable", "cloudflare-pages"],
    dev: true,
  }
);

const cloudflareModule = defineNitroPreset(
  {
    extends: "base-worker",
    entry: "./cloudflare/runtime/cloudflare-module",
    output: {
      publicDir: "{{ output.dir }}/public/{{ baseURL }}",
    },
    exportConditions: ["workerd", "worker"],
    minify: false,
    commands: {
      preview: "npx wrangler --cwd ./ dev",
      deploy: "npx wrangler --cwd ./ deploy",
    },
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
    hooks: {
      "build:before": async (nitro) => {
        extendEnv(nitro, unenvCfExternals);
        await enableNodeCompat(nitro);
        setupEntryExports(nitro);
        setupTracingBridge(nitro);
      },
      "prerender:init": (prerenderer) => {
        extendEnv(prerenderer, unenvCfPrerender);
      },
      async compiled(nitro: Nitro) {
        await writeWranglerConfig(nitro, "module");
        await writeCFHeaders(nitro, "assets");
        await moveCFRedirects(nitro);

        await writeFile(
          resolve(nitro.options.output.dir, "package.json"),
          JSON.stringify({ private: true, main: "./server/index.mjs" }, null, 2)
        );
        await writeFile(
          resolve(nitro.options.output.dir, "package-lock.json"),
          JSON.stringify({ lockfileVersion: 1 }, null, 2)
        );
      },
    },
  },
  {
    name: "cloudflare-module" as const,
    stdName: "cloudflare_workers",
  }
);

// Build Output for the `cf` CLI (https://developers.cloudflare.com/cf/projects/)
const cloudflare = defineNitroPreset(
  {
    extends: "base-worker",
    entry: "./cloudflare/runtime/cloudflare-module",
    output: {
      dir: "{{ rootDir }}/.cloudflare/output/v1",
      serverDir: "{{ output.dir }}/workers/default/bundle",
      publicDir: "{{ output.dir }}/workers/default/assets/{{ baseURL }}",
    },
    exportConditions: ["workerd", "worker"],
    minify: false,
    commands: {
      deploy: "npx cf deploy --prebuilt",
    },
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
    hooks: {
      "build:before": async (nitro) => {
        extendEnv(nitro, unenvCfExternals);
        await enableNodeCompat(nitro);
        setupEntryExports(nitro);
        setupTracingBridge(nitro);
        await setupBuildOutput(nitro);
      },
      async compiled(nitro: Nitro) {
        await writeCFHeaders(nitro, "assets");
        await moveCFRedirects(nitro);
        await writeBuildOutput(nitro);
      },
    },
  },
  {
    name: "cloudflare" as const,
  }
);

/** @deprecated `cloudflare-module` exports the `$DurableObject` class. */
const cloudflareDurable = defineNitroPreset(
  {
    extends: "cloudflare-module",
    hooks: {
      "build:before": (nitro) => {
        nitro.logger.warn(
          "[cloudflare] The `cloudflare_durable` preset is deprecated. Use `cloudflare_module` instead: it exports the same `$DurableObject` class and forwards WebSocket upgrades to it when its binding is declared in your Wrangler configuration."
        );
      },
    },
  },
  {
    name: "cloudflare-durable" as const,
  }
);

export default [
  cloudflarePages,
  cloudflarePagesStatic,
  cloudflareModule,
  cloudflare,
  cloudflareDurable,
  cloudflareDev,
];

// Builds for workerd like the production presets
async function setupMiniflareDev(nitro: Nitro) {
  // Resolve packages for workerd (it rejects the CJS entries of the `node` condition)
  nitro.options.exportConditions = [
    ...new Set([
      "workerd",
      "worker",
      ...nitro.options.exportConditions!.filter((c) => c !== "node"),
    ]),
  ];
  extendEnv(nitro, unenvCfExternals);
  if (hasCloudflareConfig(nitro.options.rootDir)) {
    warnIgnoredWranglerConfig(nitro);
  }
  await setupDevEntryExports(nitro);
  // The bridge imports `cloudflare:workers`, only available in workerd
  setupTracingBridge(nitro);
}

/**
 * Export tracing-channel spans as Cloudflare custom spans (`tracing.enterSpan`)
 * Registered first (unshift) so the bridge subscribes to the traced channels at
 * startup, before any request is handled.
 */
function setupTracingBridge(nitro: Nitro) {
  if (!nitro.options.tracingChannel) {
    return;
  }
  nitro.options.plugins ??= [];

  nitro.options.plugins.unshift(join(presetsDir, "cloudflare/runtime/telemetry/plugin"));
}
