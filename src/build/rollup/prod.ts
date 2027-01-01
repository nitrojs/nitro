import type { Nitro, RollupConfig } from "nitro/types";
import { formatCompatibilityDate } from "compatx";
import { scanHandlers } from "../../scan.ts";
import { finishProductionBuild } from "../_prod.ts";
import { formatRollupError } from "./error.ts";
import { compressPublicAssets } from "../../utils/compress.ts";
import type { RollupOptions, RollupOutput } from "rollup";
import { importRollup } from "./_import.ts";

export async function buildProduction(nitro: Nitro, rollupConfig: RollupConfig) {
  const rollup = await importRollup(nitro);

  const buildStartTime = Date.now();

  await scanHandlers(nitro);

  if (nitro.options.compressPublicAssets) {
    await compressPublicAssets(nitro);
  }

  let output: RollupOutput | undefined;
  if (!nitro.options.static) {
    nitro.logger.info(
      `Building server (builder: \`rollup\`, preset: \`${nitro.options.preset}\`, compatibility date: \`${formatCompatibilityDate(nitro.options.compatibilityDate)}\`)`
    );
    const build = await rollup.rollup(rollupConfig as RollupOptions).catch((error) => {
      nitro.logger.error(formatRollupError(error));
      throw error;
    });

    output = await build.write(rollupConfig.output!);
  }

  await finishProductionBuild(nitro, { startTime: buildStartTime, output });
}
