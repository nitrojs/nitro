import type { Nitro } from "nitro/types";
import { glob } from "tinyglobby";
import { dirname } from "pathe";

export async function warnModuleCount(nitro: Nitro) {
  if (nitro.options.static) {
    return;
  }

  const files = await glob("**/*.{js,mjs}", {
    cwd: nitro.options.output.serverDir,
    onlyFiles: true,
  });
  if (files.length < 5000) {
    return;
  }

  const directories = new Map<string, number>();
  for (const file of files) {
    const directory = dirname(file);
    directories.set(directory, (directories.get(directory) || 0) + 1);
  }
  const largest = [...directories].sort((a, b) => b[1] - a[1])[0]!;
  nitro.logger.warn(
    `[cloudflare] Worker output contains ${files.length} JavaScript modules and may exceed Cloudflare's multipart upload limit. Largest directory: ${largest[0]} (${largest[1]} modules). Reduce the number of output chunks or consolidate server assets before deploying.`
  );
}
