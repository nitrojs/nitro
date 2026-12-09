import { defineNitroPreset } from "../_utils/preset.ts";
import { writeFile } from "../_utils/fs.ts";
import { resolve } from "pathe";
import { builtinModules } from "node:module";
import { extendEnv, type PresetEnv } from "../../build/env.ts";
import { isNodeBuiltin } from "../../build/plugins/builtins.ts";

// Deno before 2.9 only resolves builtins by their `node:` id: an `import "zlib"` fails to load
const denoEnv: PresetEnv = {
  alias: Object.fromEntries(
    builtinModules
      .filter((id) => isNodeBuiltin(id) && !id.includes(":"))
      .map((id) => [id, `node:${id}`])
  ),
};

const denoServer = defineNitroPreset(
  {
    entry: "./deno/runtime/deno-server",
    serveStatic: true,
    exportConditions: ["deno"],
    commands: {
      preview: "deno -A ./server/index.mjs",
    },
    rollupConfig: {
      // Builtins imported by their bare id are externalized with their `node:` id (see `denoEnv`)
      external: (id) => id.startsWith("https://") || id.startsWith("node:"),
      output: {
        hoistTransitiveImports: false,
      },
    },
    hooks: {
      "build:before": (nitro) => {
        extendEnv(nitro, denoEnv);
      },
      async compiled(nitro) {
        // https://docs.deno.com/runtime/fundamentals/configuration/
        const denoJSON = {
          tasks: {
            start: "deno run -A ./server/index.mjs",
          },
        };
        await writeFile(
          resolve(nitro.options.output.dir, "deno.json"),
          JSON.stringify(denoJSON, null, 2)
        );
      },
    },
  },
  {
    name: "deno-server" as const,
    stdName: "deno-deploy",
    aliases: ["deno"],
  }
);

export default [denoServer] as const;
