import type { BunConfig, Nitro } from "nitro/types";
import type { RollupOutput } from "rollup";
import { formatCompatibilityDate } from "compatx";
import { scanHandlers } from "../../scan.ts";
import { compressPublicAssets } from "../../utils/compress.ts";
import { finishProductionBuild } from "../_prod.ts";
import type { PluginContainer } from "./_plugins.ts";
import { bundle } from "./_bundle.ts";

export async function buildProduction(nitro: Nitro, config: BunConfig, container: PluginContainer) {
  const buildStartTime = Date.now();

  await scanHandlers(nitro);

  if (nitro.options.compressPublicAssets) {
    await compressPublicAssets(nitro);
  }

  let output: RollupOutput | undefined;
  if (!nitro.options.static) {
    nitro.logger.info(
      `Building server (builder: \`bun\`, preset: \`${nitro.options.preset}\`, compatibility date: \`${formatCompatibilityDate(nitro.options.compatibilityDate)}\`)`
    );
    output = (await bundle(nitro, config, container)).output;
  }

  await finishProductionBuild(nitro, { startTime: buildStartTime, output });
}
