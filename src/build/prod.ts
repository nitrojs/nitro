import type { Nitro } from "nitro/types";
import type { RolldownOutput } from "rolldown";
import type { RollupOutput } from "rollup";
import { relative } from "pathe";
import { generateFSTree } from "../utils/fs-tree.ts";
import { writeBuildInfo } from "./info.ts";

/** Writes build info, logs server output summary, calls `compiled`, and prints CLI hints. */
export async function finishProductionBuild(
  nitro: Nitro,
  opts: { startTime: number; output?: RolldownOutput | RollupOutput }
) {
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

/** Logs preview and deploy CLI hints for a completed production build. */
export function logBuildHints(nitro: Nitro, opts: { defaultPreviewCommand?: string } = {}) {
  const rOutput = relative(process.cwd(), nitro.options.output.dir);
  const rewriteRelativePaths = (input: string) =>
    input.replace(/([\s:])\.\/(\S*)/g, `$1${rOutput}/$2`);

  const previewCommand =
    nitro.options.framework.previewCommand || opts.defaultPreviewCommand || "npx nitro preview";
  nitro.logger.success(`You can preview this build using \`${previewCommand}\``);
  if (nitro.options.commands.deploy) {
    const deployCommand = nitro.options.framework.deployCommand || "npx nitro deploy --prebuilt";
    nitro.logger.success(
      rewriteRelativePaths(`You can deploy this build using \`${deployCommand}\``)
    );
  }
}
