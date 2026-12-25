import type { Nitro } from "nitro/types";
import type { Stats } from "node:fs";
import type { DevEnvironment, ViteDevServer, WatchOptions } from "vite";
import { basename, dirname, join, normalize } from "pathe";
import picomatch from "picomatch";
import { scanHandlers } from "../../scan.ts";
import { createWatcher, onWatchError } from "../../utils/watch.ts";

const serverEntryRe = /^server\.[mc]?[jt]sx?$/;
const watchReloadEvents = new Set(["add", "addDir", "unlink", "unlinkDir"]);

/**
 * Calls `onChange` when files are added to or removed from the scan dirs (or a root `server.*`
 * entry), when a `public/` dir is added or removed, and on the `build:reload` hook.
 */
export function watchScanDirs(nitro: Nitro, server: ViteDevServer, onChange: () => void): void {
  const scanDirs = nitro.options.scanDirs.flatMap((dir) => [
    join(dir, nitro.options.apiDir || "api"),
    join(dir, nitro.options.routesDir || "routes"),
    join(dir, "middleware"),
    join(dir, "plugins"),
    join(dir, "modules"),
    join(dir, "tasks"),
  ]);
  const publicDirs = [nitro.options.rootDir, ...nitro.options.scanDirs].map((dir) =>
    join(dir, "public")
  );

  const shouldReload = (path: string) => {
    path = normalize(path);
    return (
      isWithin(path, scanDirs) ||
      (serverEntryRe.test(basename(path)) && dirname(path) + "/" === nitro.options.rootDir)
    );
  };

  const onEvent = (event: string, path: string) => {
    if (
      (watchReloadEvents.has(event) && shouldReload(path)) ||
      ((event === "addDir" || event === "unlinkDir") && publicDirs.includes(normalize(path)))
    ) {
      onChange();
    }
  };

  const outsideDirs = [...scanDirs, ...publicDirs].filter(
    (dir) => !dir.startsWith(server.config.root + "/")
  );

  // Reuse vite's watcher (root is already watched) to avoid extra system watchers
  server.watcher.on("error", (error) => onWatchError(nitro, error));
  server.watcher.on("all", (event, path) => {
    // Already reported by the outside watcher (vite delays `unlink`, which would reload twice)
    if (!isWithin(normalize(path), outsideDirs)) {
      onEvent(event, path);
    }
  });
  watchOutsideRoot(nitro, server, outsideDirs, onEvent);

  nitro.hooks.hook("build:reload", () => onChange());
}

/**
 * Rescans handlers and invalidates the `nitro` environment, so virtual modules render again.
 */
export async function rescanHandlers(nitro: Nitro, env: DevEnvironment): Promise<void> {
  await scanHandlers(nitro);
  nitro.routing.sync();
  env.moduleGraph.invalidateAll();
}

/**
 * Watches the dirs outside of the vite root until vite's watcher is closed. Vite bundles chokidar
 * v3, which misses most of the paths that do not exist yet when they are added.
 */
function watchOutsideRoot(
  nitro: Nitro,
  server: ViteDevServer,
  outsideDirs: string[],
  onEvent: (event: string, path: string) => void
): void {
  const watchOptions = server.config.server.watch;
  if (watchOptions === null || outsideDirs.length === 0) {
    return;
  }
  // Other plugins (and vite's HMR) rely on the events of vite's own watcher
  server.watcher.add(outsideDirs);

  const watcher = createWatcher(nitro, outsideDirs, {
    ignoreInitial: true,
    // A file removed and re-added within 100ms is reported as a `change` with `atomic`
    atomic: false,
    ignored: ignoreMatcher(server.watcher.options.ignored),
    usePolling: watchOptions?.usePolling,
    interval: watchOptions?.interval,
    binaryInterval: watchOptions?.binaryInterval,
    awaitWriteFinish: watchOptions?.awaitWriteFinish,
  }).on("all", onEvent);

  // Nitro can outlive the server (`server.restart()`)
  const closeViteWatcher = server.watcher.close.bind(server.watcher);
  server.watcher.close = async () => {
    await Promise.all([closeViteWatcher(), watcher.close()]);
  };
}

function isWithin(path: string, dirs: string[]): boolean {
  return dirs.some((dir) => path === dir || path.startsWith(dir + "/"));
}

/** Compiles vite's ignore patterns, as chokidar only supports globs up to v3. */
function ignoreMatcher(ignored: WatchOptions["ignored"] = []) {
  const patterns = [ignored].flat();
  const globs = patterns.filter((pattern) => typeof pattern === "string");
  const others = patterns.filter((pattern) => typeof pattern !== "string");
  const isNegated = picomatch(
    globs.filter((glob) => glob.startsWith("!")).map((glob) => glob.slice(1)),
    { dot: true }
  );
  const isIgnored = picomatch(
    globs.filter((glob) => !glob.startsWith("!")).flatMap((glob) => [glob, `${glob}/**`]),
    { dot: true }
  );
  return (path: string, stats?: Stats): boolean => {
    path = normalize(path);
    return (
      !isNegated(path) &&
      (isIgnored(path) ||
        others.some((pattern) =>
          typeof pattern === "function"
            ? (pattern as (path: string, stats?: Stats) => boolean)(path, stats)
            : path.search(pattern) !== -1
        ))
    );
  };
}
