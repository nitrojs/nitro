import type { Nitro, NitroConfig } from "nitro/types";
import { defineCommand } from "citty";
import { consola } from "consola";
import { build, createNitro, prepare } from "../../builder.ts";
import { resolve } from "pathe";
import { commonArgs } from "../common.ts";
import { createDevServer } from "../../dev/server.ts";
import { onWatchError } from "../../utils/watch.ts";

const hmrKeyRe = /^runtimeConfig\.|routeRules\./;

export default defineCommand({
  meta: {
    name: "dev",
    description: "Start the development server",
  },
  args: {
    ...commonArgs,
    port: { type: "string", description: "specify port" },
    host: { type: "string", description: "specify hostname " },
    envName: {
      type: "string",
      alias: "mode",
      description:
        "The environment name used to apply `$env.<name>` config overrides and exposed as `import.meta.envName` (default: `development`).",
    },
  },
  async run({ args }) {
    await runDev({
      rootDir: resolve((args.dir || args._dir || ".") as string),
      port: args.port,
      host: args.host,
      envName: args.envName,
    });
  },
});

export async function runDev(opts: {
  rootDir: string;
  port?: string;
  host?: string;
  envName?: string;
  config?: NitroConfig;
}) {
  let nitro: Nitro;
  // Watcher errors (e.g. ENOSPC) from bundler internals cannot be handled at the source
  process.on("uncaughtException", (error) => {
    if ((error as NodeJS.ErrnoException)?.syscall !== "watch") {
      throw error;
    }
    onWatchError(nitro || { logger: consola }, error);
  });
  const reload = async () => {
    if (nitro) {
      consola.info("Restarting dev server...");
      if ("unwatch" in nitro.options._c12) {
        await nitro.options._c12.unwatch();
      }
      await nitro.close();
    }
    nitro = await createNitro(
      {
        ...opts.config,
        rootDir: opts.rootDir,
        dev: true,
        _cli: { command: "dev" },
      },
      {
        watch: true,
        c12: {
          envName: opts.envName,
          async onUpdate({ getDiff, newConfig }) {
            const diff = getDiff();

            if (diff.length === 0) {
              return; // No changes
            }

            consola.info(
              "Nitro config updated:\n" + diff.map((entry) => `  ${entry.toString()}`).join("\n")
            );

            await (diff.every((e) => hmrKeyRe.test(e.key))
              ? nitro.updateConfig(newConfig.config || {}) // Hot reload
              : reload()); // Full reload
          },
        },
      }
    );
    nitro.hooks.hookOnce("restart", reload);
    const server = createDevServer(nitro);

    await server.listen({
      port: opts.port || nitro.options.devServer.port,
      // Only this machine, unless a host is given
      hostname:
        opts.host ||
        nitro.options.devServer.hostname ||
        process.env.NITRO_HOST ||
        process.env.HOST ||
        "localhost",
    });
    await prepare(nitro);
    await build(nitro);
  };
  await reload();
}
