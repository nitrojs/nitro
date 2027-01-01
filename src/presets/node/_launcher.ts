import type { Nitro } from "nitro/types";
import { readFile, rename } from "node:fs/promises";
import { join } from "pathe";
import { writeFile } from "../_utils/fs.ts";

export async function writeSourceMapLauncher(nitro: Nitro, opts: { middleware: boolean }) {
  if (!nitro.options.sourcemap) {
    return;
  }

  const entryPath = join(nitro.options.output.serverDir, "index.mjs");
  const bundlePath = join(nitro.options.output.serverDir, "_app.mjs");
  await rename(entryPath, bundlePath);
  await rename(`${entryPath}.map`, `${bundlePath}.map`);

  const sourceMap = JSON.parse(await readFile(`${bundlePath}.map`, "utf8"));
  sourceMap.file = "_app.mjs";
  await writeFile(`${bundlePath}.map`, JSON.stringify(sourceMap));

  const bundle = await readFile(bundlePath, "utf8");
  await writeFile(
    bundlePath,
    bundle.replace("//# sourceMappingURL=index.mjs.map", "//# sourceMappingURL=_app.mjs.map")
  );

  await writeFile(
    entryPath,
    [
      "process.setSourceMapsEnabled(true);",
      'const entry = await import("./_app.mjs");',
      opts.middleware
        ? "export const middleware = entry.middleware;\nexport const handleUpgrade = entry.handleUpgrade;"
        : "export default entry.default;",
      "",
    ].join("\n")
  );
}
