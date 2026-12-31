import type { Nitro, RollupConfig } from "nitro/types";
import type { Plugin } from "rollup";
import { defu } from "defu";
import alias from "@rollup/plugin-alias";
import commonjs from "@rollup/plugin-commonjs";
import inject from "@rollup/plugin-inject";
import json from "@rollup/plugin-json";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import { oxc } from "../plugins/oxc.ts";
import { assetUrls } from "../plugins/asset-urls.ts";
import { isNodeBuiltin } from "../plugins/builtins.ts";
import { baseBuildConfig } from "../config.ts";
import { baseBuildPlugins, withBuildPlugins } from "../plugins.ts";
import { createChunkNames, libManualChunks } from "../chunks.ts";
import { virtualFilters } from "./_virtual-filters.ts";

export const getRollupConfig = async (nitro: Nitro): Promise<RollupConfig> => {
  const base = await baseBuildConfig(nitro);
  const chunkNames = createChunkNames(nitro);

  const tsc = nitro.options.typescript.tsConfig?.compilerOptions;

  let config: RollupConfig = {
    input: nitro.options.entry,
    external: [...base.env.external],
    plugins: await withBuildPlugins(nitro, [
      chunkNames,
      ...(await baseBuildPlugins(nitro, base)),
      await oxc(nitro, {
        sourcemap: !!nitro.options.sourcemap,
        minify: nitro.options.minify ? { ...nitro.options.oxc?.minify } : false,
        transform: {
          target: "esnext",
          cwd: nitro.options.rootDir,
          ...nitro.options.oxc?.transform,
          jsx: {
            runtime: tsc?.jsx === "react" ? "classic" : "automatic",
            pragma: tsc?.jsxFactory,
            pragmaFrag: tsc?.jsxFragmentFactory,
            importSource: tsc?.jsxImportSource,
            development: nitro.options.dev,
            ...nitro.options.oxc?.transform?.jsx,
          },
        },
      }),
      alias({ entries: base.aliases }),
      nodeResolve({
        extensions: base.extensions,
        preferBuiltins: nitro.options.node ? isNodeBuiltin : false,
        rootDir: nitro.options.rootDir,
        exportConditions: nitro.options.exportConditions,
      }),
      (commonjs as unknown as typeof commonjs.default)({
        ...nitro.options.commonJS,
      }),
      (json as unknown as typeof json.default)(),
      ...(Object.keys(base.env.inject).length > 0
        ? [(inject as unknown as typeof inject.default)(base.env.inject)]
        : []),
      // Emitted files are read from the filesystem, which worker runtimes do not have
      nitro.options.node && (await assetUrls(nitro)),
    ]),
    onwarn(warning, rollupWarn) {
      if (!base.ignoreWarningCodes.has(warning.code || "")) {
        rollupWarn(warning);
      }
    },
    output: {
      format: "esm",
      // `assert` was removed in Node.js v22; Rollup 5 defaults to `with` (rollup/rollup#6248).
      importAttributesKey: "with",
      entryFileNames: "index.mjs",
      chunkFileNames: chunkNames.getChunkName,
      dir: nitro.options.output.serverDir,
      inlineDynamicImports: nitro.options.inlineDynamicImports,
      generatedCode: { constBindings: true },
      sourcemap: nitro.options.sourcemap,
      sourcemapExcludeSources: true,
      sourcemapIgnoreList: (id) => id.includes("node_modules"),
      manualChunks: libManualChunks,
    },
  } satisfies RollupConfig;

  config.plugins = (config.plugins as Plugin[]).map((plugin) => virtualFilters(plugin));

  config = defu(nitro.options.rollupConfig as any, config);

  const outputConfig = config.output as NonNullable<RollupConfig["output"]>;
  if (outputConfig.inlineDynamicImports || outputConfig.format === "iife") {
    delete outputConfig.manualChunks;
  }

  return config;
};
