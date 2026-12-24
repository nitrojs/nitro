import type { Nitro, NitroConfig } from "nitro/types";
import { networkInterfaces } from "node:os";
import { defineCommand, parseArgs } from "citty";
import { consola } from "consola";
import { build, createNitro, prepare } from "../../builder.ts";
import { resolve } from "pathe";
import { commonArgs } from "../common.ts";
import { createDevServer } from "../../dev/server.ts";
import { DevAccess } from "../../dev/access/guard.ts";
import {
  devListenOptions,
  formatDevServerURLs,
  getDevServerURLs,
  normalizeHostArgs,
  resolveDevHostname,
} from "../_host.ts";
import { createEntryPortListener, mayHaveEntryPort } from "../_port.ts";
import { onWatchError } from "../../utils/watch.ts";

const hmrKeyRe = /^runtimeConfig\.|routeRules\./;

const devArgs = {
  ...commonArgs,
  port: { type: "string", description: "specify port" },
  host: {
    type: "string",
    description: "specify hostname (`--host` alone listens on all addresses)",
  },
  envName: {
    type: "string",
    alias: "mode",
    description:
      "The environment name used to apply `$env.<name>` config overrides and exposed as `import.meta.envName` (default: `development`).",
  },
} as const;

export default defineCommand({
  meta: {
    name: "dev",
    description: "Start the development server",
  },
  args: devArgs,
  async run({ rawArgs }) {
    const args = parseArgs(normalizeHostArgs(rawArgs), devArgs);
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

    // Without an explicit port, the one of the server entry is only known once the worker runs it
    const port =
      (opts.port || undefined) ??
      nitro.options.devServer.port ??
      (process.env.NITRO_PORT || undefined);
    const waitForEntry = port === undefined && (await mayHaveEntryPort(nitro));
    const server = createDevServer(nitro, {
      onEntryPort: waitForEntry
        ? createEntryPortListener(nitro, (port) => listen(port))
        : undefined,
    });

    // Only this machine, unless a host is given
    const hostname = resolveDevHostname(
      opts.host || nitro.options.devServer.hostname || process.env.NITRO_HOST || process.env.HOST
    );
    const listen = (port: number | string = process.env.PORT || 3000) => {
      const listener = server.listen({ ...devListenOptions(hostname), port, silent: true });
      listener.ready().then(
        () => printDevServerURLs(nitro, { hostname, url: listener.url }),
        (error) => nitro.logger.error("Failed to start the dev server:", error)
      );
    };
    if (!waitForEntry) {
      listen(port);
    }
    await prepare(nitro);
    await build(nitro);
  };
  await reload();
}

function printDevServerURLs(nitro: Nitro, opts: { hostname?: string; url?: string }) {
  if (!opts.url || !URL.canParse(opts.url)) {
    return;
  }
  const url = new URL(opts.url);
  const urls = getDevServerURLs({
    hostname: opts.hostname,
    port: url.port,
    protocol: url.protocol,
    baseURL: nitro.options.baseURL,
    interfaces: networkInterfaces(),
  });
  const accessControl = new DevAccess(nitro).resolve("listener").enabled;
  console.log(formatDevServerURLs(urls, { accessControl }).join("\n"));
}
