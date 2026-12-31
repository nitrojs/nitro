import type { Nitro, RollupConfig } from "nitro/types";
import type { RollupOptions, RollupWatcher } from "rollup";
import { defu } from "defu";
import { basename, join, resolve } from "pathe";
import { debounce } from "perfect-debounce";
import { scanHandlers } from "../../scan.ts";
import { createWatcher } from "../../utils/watch.ts";
import { invalidateChunkNameCache } from "../chunks.ts";
import { formatRollupError } from "./error.ts";
import { formatCompatibilityDate } from "compatx";
import { importRollup } from "./_import.ts";

export async function watchDev(nitro: Nitro, rollupConfig: RollupConfig) {
  const entry = resolve(nitro.options.output.serverDir, "index.mjs");
  const rollup = await importRollup(nitro);

  let rollupWatcher: RollupWatcher;

  async function load() {
    if (rollupWatcher) {
      await rollupWatcher.close();
    }
    await scanHandlers(nitro);
    nitro.routing.sync();
    invalidateChunkNameCache(rollupConfig);
    rollupWatcher = startRollupWatcher(nitro, rollupConfig);
  }
  const reload = debounce(load);

  const scanDirs = nitro.options.scanDirs.flatMap((dir) => [
    join(dir, nitro.options.apiDir || "api"),
    join(dir, nitro.options.routesDir || "routes"),
    join(dir, "middleware"),
    join(dir, "plugins"),
    join(dir, "modules"),
    join(dir, "tasks"),
  ]);

  const watchReloadEvents = new Set(["add", "addDir", "unlink", "unlinkDir"]);
  const scanDirsWatcher = createWatcher(nitro, scanDirs, {
    ignoreInitial: true,
    // A file removed and re-added within 100ms is reported as a `change` with `atomic`
    atomic: false,
  }).on("all", (event, path, stat) => {
    if (watchReloadEvents.has(event)) {
      reload();
    }
  });

  const serverEntryRe = /^server\.[mc]?[jt]sx?$/;
  const rootDirWatcher = createWatcher(nitro, nitro.options.rootDir, {
    ignoreInitial: true,
    atomic: false,
    depth: 0,
  }).on("all", (event, path) => {
    if (watchReloadEvents.has(event) && serverEntryRe.test(basename(path))) {
      reload();
    }
  });

  nitro.hooks.hook("close", () => {
    rollupWatcher.close();
    scanDirsWatcher.close();
    rootDirWatcher.close();
  });

  nitro.hooks.hook("build:reload", () => reload());

  nitro.logger.info(
    `Starting dev watcher (builder: \`rollup\`, preset: \`${nitro.options.preset}\`, compatibility date: \`${formatCompatibilityDate(nitro.options.compatibilityDate)}\`)`
  );

  await load();

  function startRollupWatcher(nitro: Nitro, rollupConfig: RollupConfig) {
    const watcher = rollup.watch(
      defu(rollupConfig as RollupOptions, {
        watch: {
          chokidar: nitro.options.watchOptions,
        },
      })
    );
    let start: number;

    watcher.on("event", (event) => {
      // START > BUNDLE_START > BUNDLE_END > END
      // START > BUNDLE_START > ERROR > END
      switch (event.code) {
        case "START": {
          start = Date.now();
          nitro.hooks.callHook("dev:start");
          break;
        }
        case "BUNDLE_END": {
          nitro.hooks.callHook("compiled", nitro);
          if (nitro.options.logging.buildSuccess) {
            nitro.logger.success(`Server built`, start ? `in ${Date.now() - start}ms` : "");
          }
          nitro.hooks.callHook("dev:reload", { entry });
          break;
        }
        case "ERROR": {
          nitro.logger.error(formatRollupError(event.error));
          nitro.hooks.callHook("dev:error", event.error);
        }
      }
    });

    return watcher;
  }
}
