import type { Nitro } from "nitro/types";
import type { Configuration, Stats } from "@rspack/core";
import { formatCompatibilityDate } from "compatx";

import { scanHandlers } from "../../scan.ts";
import { finishProductionBuild } from "../prod.ts";
import { compressPublicAssets } from "../../utils/compress.ts";

export async function buildProduction(
  nitro: Nitro,
  config: Configuration,
  rspack: typeof import("@rspack/core")
) {
  const buildStartTime = Date.now();
  await beforeServerBuild(nitro);

  let stats: Stats | undefined;
  if (!nitro.options.static) {
    const compiler = rspack.rspack(config);
    stats = await new Promise<Stats | undefined>((resolve, reject) =>
      compiler.run((error, stats) => (error ? reject(error) : resolve(stats)))
    ).finally(() => new Promise((resolve) => compiler.close(resolve)));
    if (stats?.hasErrors()) {
      throw new Error(`Rspack build failed:\n${stats.toString("errors-only")}`);
    }
  }

  await afterServerBuild(nitro, { stats, startTime: buildStartTime });
}

/** Scans handlers before the server build (and compresses public assets). */
export async function beforeServerBuild(nitro: Nitro) {
  await scanHandlers(nitro);

  if (nitro.options.compressPublicAssets) {
    await compressPublicAssets(nitro);
  }

  if (!nitro.options.static) {
    nitro.logger.info(
      `Building server (builder: \`rspack\`, preset: \`${nitro.options.preset}\`, compatibility date: \`${formatCompatibilityDate(nitro.options.compatibilityDate)}\`)`
    );
  }
}

/** Writes the build info and logs the output after a (successful) server build. */
export async function afterServerBuild(nitro: Nitro, opts: { stats?: Stats; startTime: number }) {
  const { stats } = opts;
  if (stats?.hasWarnings()) {
    nitro.logger.warn(stats.toString("errors-warnings"));
  }

  // Split initial chunks (`_libs/*`) come first in the files of the entrypoint. The entry is
  // `index` unless `rspackConfig.entry` replaces it (a single string entry is named `main`).
  const entrypoints = stats?.compilation.entrypoints;
  const entrypoint =
    entrypoints?.get("index") ??
    (entrypoints?.size === 1 ? [...entrypoints.values()][0] : undefined);
  const entryChunk = entrypoint?.getEntrypointChunk();
  const entryFileName = [...(entryChunk?.files || [])].find((file) => /\.m?js$/.test(file));

  // Build info only needs the entry chunk of the output
  const output = entryFileName
    ? { output: [{ type: "chunk", isEntry: true, fileName: entryFileName }] }
    : undefined;
  await finishProductionBuild(nitro, {
    startTime: opts.startTime,
    output: output as Parameters<typeof finishProductionBuild>[1]["output"],
  });
}
