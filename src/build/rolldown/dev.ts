import type { Nitro } from "nitro/types";
import type { RolldownWatcher, RolldownOptions } from "rolldown";
import { basename, join, resolve } from "pathe";
import { debounce } from "perfect-debounce";
import { scanHandlers } from "../../scan.ts";
import { createWatcher } from "../../utils/watch.ts";
import { invalidateChunkNameCache } from "../chunks.ts";
import { formatCompatibilityDate } from "compatx";

export async function watchDev(
  nitro: Nitro,
  config: RolldownOptions,
  rolldown: typeof import("rolldown")
) {
  const entry = resolve(nitro.options.output.serverDir, "index.mjs");
  let watcher: RolldownWatcher;

  async function load() {
    if (watcher) {
      await watcher.close();
    }
    await scanHandlers(nitro);
    nitro.routing.sync();
    invalidateChunkNameCache(config);
    watcher = startWatcher(nitro, config);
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
  }).on("all", (event) => {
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
    watcher.close();
    scanDirsWatcher.close();
    rootDirWatcher.close();
  });

  nitro.hooks.hook("build:reload", () => reload());

  nitro.logger.info(
    `Starting dev watcher (builder: \`rolldown\`, preset: \`${nitro.options.preset}\`, compatibility date: \`${formatCompatibilityDate(nitro.options.compatibilityDate)}\`)`
  );

  await load();

  function startWatcher(nitro: Nitro, config: RolldownOptions) {
    const watcher = rolldown.watch(config);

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
          nitro.logger.error(event.error);
          nitro.hooks.callHook("dev:error", event.error);
        }
      }
    });

    return watcher;
  }
}
