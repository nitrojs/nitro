import type { Nitro } from "nitro/types";
import { generateFSTree } from "../utils/fs-tree.ts";
import { writeBuildInfo, type BuildOutput } from "./info.ts";

export interface FinishProductionBuildOptions {
  startTime: number;
  output?: BuildOutput;
}

export interface LogBuildHintsOptions {
  defaultPreviewCommand?: string;
}

export async function finishProductionBuild(
  nitro: Nitro,
  opts: FinishProductionBuildOptions
): Promise<void> {
  await writeBuildInfo(nitro, opts.output);

  if (!nitro.options.static) {
    if (nitro.options.logging.buildSuccess) {
      nitro.logger.success(`Server built in ${Date.now() - opts.startTime}ms`);
    }
    if (nitro.options.logLevel > 1) {
      process.stdout.write(
        (await generateFSTree(nitro.options.output.serverDir, {
          compressedSizes: nitro.options.logging.compressedSizes,
        })) || ""
      );
    }
  }

  await nitro.hooks.callHook("compiled", nitro);

  logBuildHints(nitro);
}

export function logBuildHints(nitro: Nitro, opts?: LogBuildHintsOptions): void {
  const previewCommand =
    nitro.options.framework.previewCommand || opts?.defaultPreviewCommand || "npx nitro preview";
  nitro.logger.success(`You can preview this build using \`${previewCommand}\``);

  if (nitro.options.commands.deploy) {
    const deployCommand = nitro.options.framework.deployCommand || "npx nitro deploy --prebuilt";
    nitro.logger.success(`You can deploy this build using \`${deployCommand}\``);
  }
}
