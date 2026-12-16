import { defineCommand } from "citty";
import type { DateString } from "compatx";
import { build, copyPublicAssets, createNitro, prepare, prerender } from "../../builder.ts";
import { resolve } from "pathe";
import { commonArgs } from "../common.ts";

export const buildArgs = {
  ...commonArgs,
  minify: {
    type: "boolean",
    description:
      "Minify the output (overrides preset defaults you can also use `--no-minify` to disable).",
  },
  preset: {
    type: "string",
    description: "The build preset to use (you can also use `NITRO_PRESET` environment variable).",
  },
  builder: {
    type: "string",
    description: "The builder to use (you can also use `NITRO_BUILDER` environment variable).",
  },
  compatibilityDate: {
    type: "string",
    description:
      "The date to use for preset compatibility (you can also use `NITRO_COMPATIBILITY_DATE` environment variable).",
  },
  envName: {
    type: "string",
    alias: "mode",
    description:
      "The environment name used to apply `$env.<name>` config overrides and exposed as `import.meta.envName` (default: `production`).",
  },
} as const;

export default defineCommand({
  meta: {
    name: "build",
    description: "Build nitro project for production",
  },
  args: buildArgs,
  async run({ args }) {
    const rootDir = resolve((args.dir || args._dir || ".") as string);
    const nitro = await createNitro(
      {
        rootDir,
        dev: false,
        minify: args.minify,
        preset: args.preset,
        builder: args.builder as "rollup" | "rolldown" | "rspack" | "vite" | "bun",
      },
      {
        compatibilityDate: args.compatibilityDate as DateString,
        c12: { envName: args.envName },
      }
    );
    await prepare(nitro);
    // The vite builder copies public assets and prerenders after building the client
    if (nitro.options.builder !== "vite") {
      await copyPublicAssets(nitro);
      await prerender(nitro);
    }
    await build(nitro);
    await nitro.close();
  },
});
