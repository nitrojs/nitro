import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { defu } from "defu";
import mime from "mime";
import { isCaseInsensitiveFS, writeFile, prettyPath } from "../utils/fs.ts";
import type { Nitro, NormalizedRouteRules, PrerenderRoute } from "nitro/types";
import { join, relative, resolve } from "pathe";
import { createRouter, addRoute, findAllRoutes } from "rou3";
import { decodePath, joinURL, withBase, withoutBase, withTrailingSlash } from "ufo";
import { build } from "../build/build.ts";
import { resolveRolldown } from "../build/rolldown/_import.ts";
import { viteDepPaths } from "../build/vite/_import.ts";
import { createNitro } from "../nitro.ts";
import { compressPublicAssets } from "../utils/compress.ts";
import { runParallel } from "../utils/parallel.ts";
import {
  clearLinkParents,
  extractLinks,
  formatPrerenderRoute,
  getLinkParents,
  matchesIgnorePattern,
} from "./utils.ts";
import { getPrerenderMeta } from "./_meta.ts";
import { scanUnprefixedPublicAssets } from "../build/assets.ts";
import { isPrefixedPublicAssetDir } from "../config/resolvers/assets.ts";
import { toRequest, type HTTPError } from "h3";
import { EnvServer } from "env-runner";

const JsonSigRx = /^\s*["[{]|^\s*-?\d{1,16}(\.\d{1,17})?([Ee][+-]?\d+)?\s*$/; // From unjs/destr

export async function prerender(nitro: Nitro) {
  if (nitro.options.noPublicDir) {
    nitro.logger.warn("Skipping prerender since `noPublicDir` option is enabled.");
    return;
  }

  // Initial list of routes to prerender
  const routes = new Set(nitro.options.prerender.routes);

  // Extend with static prerender route rules
  const prerenderRulePaths = Object.entries(nitro.options.routeRules)
    .filter(([path, options]) => options.prerender && !path.includes("*"))
    .map((e) => e[0]);
  for (const route of prerenderRulePaths) {
    routes.add(route);
  }

  // Allow extending prerender routes
  await nitro.hooks.callHook("prerender:routes", routes);

  // Skip if no prerender routes specified
  if (routes.size === 0) {
    // Crawl / at least if no routes are specified
    if (nitro.options.prerender.crawlLinks) {
      routes.add("/");
    } else {
      return;
    }
  }

  // Build with prerender preset
  nitro.logger.info("Initializing prerenderer");
  nitro._prerenderedRoutes = [];
  const prerendererConfig = {
    ...nitro.options._config,
    static: false,
    compressPublicAssets: false,
    rootDir: nitro.options.rootDir,
    renderer: nitro.options.renderer,
    services: nitro.options.services,
    virtual: { ...nitro.options.virtual },
    logLevel: 0,
    preset: "nitro-prerender",
    builder: prerenderBuilder(nitro),
    deps: { ...nitro.options.deps, paths: { ...viteDepPaths(nitro) } },
  };
  await nitro.hooks.callHook("prerender:config", prerendererConfig);
  const nitroRenderer = await createNitro(prerendererConfig, {
    c12: { envName: [nitro.options.envName, "prerender"] },
  });
  nitroRenderer._pageTemplate = nitro._pageTemplate;
  nitroRenderer._serviceLoader = nitro._serviceLoader;
  const prerenderStartTime = Date.now();
  await nitro.hooks.callHook("prerender:init", nitroRenderer);
  await nitroRenderer.routing.sync();

  // Set path to preview prerendered routes relative to the "host" nitro preset
  let path = relative(nitro.options.output.dir, nitro.options.output.publicDir);
  if (!path.startsWith(".")) {
    path = `./${path}`;
  }
  nitroRenderer.options.commands.preview = `npx serve ${path}`;
  nitroRenderer.options.output.dir = nitro.options.output.dir;

  // Run prerender server in an isolate worker
  const prerenderer = await startPrerenderer(nitroRenderer);

  // Create route rule matcher
  const routeRules = createRouter<NormalizedRouteRules>();
  for (const [route, rules] of Object.entries(nitro.options.routeRules)) {
    addRoute(routeRules, undefined, route, rules);
  }

  const _getRouteRules = (path: string) =>
    defu(
      {},
      ...findAllRoutes(routeRules, undefined, path)
        .map((r) => r.data)
        .reverse()
    ) as NormalizedRouteRules;

  // Start prerendering
  const generatedRoutes = new Set();
  // Original path of crawled links whose route (relative to `baseURL`) differs from it
  const crawledLinkPaths = new Map<string, string>();
  const failedRoutes = new Set<PrerenderRoute>();
  const skippedRoutes = new Set();
  const displayedLengthWarns = new Set();
  // Output path -> the route that produced it and a hash of its contents. Two routes
  // can resolve to one file (`/other` and `/other/index.html` both become
  // `other/index.html`), which is only known once each of them has been rendered.
  // Keyed by the resolved path rather than `fileName`, so aliases pointing at one
  // file still collide. On a case-insensitive filesystem, `/About` and `/about` are one
  // file too, so the key is lower-cased there.
  const outputByFile = new Map<string, { route: string; hash: string }>();
  const caseInsensitiveFS = await isCaseInsensitiveFS(nitro.options.output.publicDir);
  const outputKey = (filePath: string) => (caseInsensitiveFS ? filePath.toLowerCase() : filePath);

  const publicAssetBases: string[] = nitro.options.publicAssets
    .filter(isPrefixedPublicAssetDir)
    .map((a) => withTrailingSlash(a.baseURL));

  for (const route of routes) {
    const base = publicAssetBases.find((base) => decodePath(route).startsWith(base));
    if (base) {
      nitro.logger.warn(
        `Skipping prerender of \`${route}\`: \`${base}\` is a public assets directory, which only serves its own files. Move the route out of it.`
      );
    }
  }

  const scannedPublicAssets = nitro.options.prerender.ignoreUnprefixedPublicAssets
    ? new Set(await scanUnprefixedPublicAssets(nitro))
    : new Set<string>();

  const canPrerender = (route = "/") => {
    // Skip if route is already generated or skipped
    if (generatedRoutes.has(route) || skippedRoutes.has(route)) {
      return false;
    }

    // Check for explicitly ignored routes
    if (nitro.options.prerender.ignore) {
      for (const pattern of nitro.options.prerender.ignore) {
        if (matchesIgnorePattern(route, pattern)) {
          return false;
        }
      }
    }

    if (publicAssetBases.some((base) => route.startsWith(base))) {
      return false;
    }

    if (scannedPublicAssets.has(route)) {
      return false;
    }

    // Check for route rules explicitly disabling prerender
    if (_getRouteRules(route).prerender === false) {
      return false;
    }

    return true;
  };

  const canWriteToDisk = (route: PrerenderRoute) => {
    // Cannot write routes with query or `..` segments
    if (route.route.includes("?") || route.route.split(/[/\\]/).includes("..")) {
      return false;
    }

    // Ensure length is not too long for filesystem
    // https://en.wikipedia.org/wiki/Comparison_of_file_systems#Limits
    const FS_MAX_SEGMENT = 255;
    // 1024 is the max path length on APFS (undocumented)
    const FS_MAX_PATH = 1024;
    const FS_MAX_PATH_PUBLIC_HTML = FS_MAX_PATH - (nitro.options.output.publicDir.length + 10);

    if (
      (route.route.length >= FS_MAX_PATH_PUBLIC_HTML ||
        route.route.split("/").some((s) => s.length > FS_MAX_SEGMENT)) &&
      !displayedLengthWarns.has(route)
    ) {
      displayedLengthWarns.add(route);
      const _route = route.route.slice(0, 60) + "...";
      if (route.route.length >= FS_MAX_PATH_PUBLIC_HTML) {
        nitro.logger.warn(
          `Prerendering long route "${_route}" (${route.route.length}) can cause filesystem issues since it exceeds ${FS_MAX_PATH_PUBLIC_HTML}-character limit when writing to \`${nitro.options.output.publicDir}\`.`
        );
      } else {
        nitro.logger.warn(
          `Skipping prerender of the route "${_route}" since it exceeds the ${FS_MAX_SEGMENT}-character limit in one of the path segments and can cause filesystem issues.`
        );
        return false;
      }
    }

    return true;
  };

  const generateRoute = async (route: string) => {
    const start = Date.now();

    // Crawled links are fetched, resolved and written by their original path
    const crawledPath = crawledLinkPaths.get(route);

    // Ensure route is decoded to start with
    route = decodeURI(route);
    const routePath = crawledPath ? decodeURI(crawledPath) : route;

    // Check if we should render route
    if (!canPrerender(route)) {
      skippedRoutes.add(route);
      return;
    }
    generatedRoutes.add(route);

    // Create result object
    const _route: PrerenderRoute = { route };

    // Fetch the route
    const encodedRoute = encodeURI(routePath);

    const req = toRequest(withBase(encodedRoute, nitro.options.baseURL), {
      headers: [["x-nitro-prerender", encodedRoute]],
    });
    const res = await prerenderer.fetch(req);
    // Data will be removed as soon as written to the disk
    let dataBuff: Buffer | undefined = Buffer.from(await res.arrayBuffer());

    Object.defineProperty(_route, "contents", {
      get: () => {
        return dataBuff ? dataBuff.toString("utf8") : undefined;
      },
      set(value: string) {
        // Only set if we didn't consume the buffer yet
        if (dataBuff) {
          dataBuff = toUnpooledBuffer(value);
        }
      },
    });
    Object.defineProperty(_route, "data", {
      get: () => {
        return dataBuff ? dataBuff.buffer : undefined;
      },
      set(value: ArrayBuffer) {
        // Only set if we didn't consume the buffer yet
        if (dataBuff) {
          dataBuff = toUnpooledBuffer(value);
        }
      },
    });

    // https://developer.mozilla.org/en-US/docs/Web/HTTP/Redirections
    const redirectCodes = [301, 302, 303, 304, 307, 308];
    if (![200, ...redirectCodes].includes(res.status)) {
      _route.error = new Error(`[${res.status}] ${res.statusText}`) as any;
      // @ts-expect-error (typed as readonly)
      _route.error!.status = res.status;
      // @ts-expect-error (typed as readonly)
      _route.error!.statusText = res.statusText;
    }

    // Measure actual time taken for generating route
    _route.generateTimeMS = Date.now() - start;

    // Guess route type and populate fileName
    const contentType = res.headers.get("content-type") || "";
    const isImplicitHTML =
      !routePath.endsWith(".html") &&
      contentType.includes("html") &&
      !JsonSigRx.test(dataBuff!.subarray(0, 32).toString("utf8"));
    const routeWithIndex = routePath.endsWith("/") ? routePath + "index" : routePath;
    const htmlPath =
      routePath.endsWith("/") || nitro.options.prerender.autoSubfolderIndex
        ? joinURL(routePath, "index.html")
        : routePath + ".html";
    _route.fileName = withoutBase(
      isImplicitHTML ? htmlPath : routeWithIndex,
      nitro.options.baseURL
    );
    // Allow overriding content-type in `prerender:generate` hook
    const inferredContentType = mime.getType(_route.fileName) || "text/plain";
    _route.contentType = contentType || inferredContentType;

    // Allow hooking before generate
    await nitro.hooks.callHook("prerender:generate", _route, nitro);
    const filePath = join(nitro.options.output.publicDir, _route.fileName);
    const claimed = outputByFile.get(outputKey(filePath));
    // A route that cannot write to an already claimed file must not change its metadata
    if (_route.contentType !== inferredContentType && !claimed) {
      const prerenderMeta = getPrerenderMeta(nitro);
      prerenderMeta[_route.fileName] ||= {};
      prerenderMeta[_route.fileName].contentType = _route.contentType;
    }

    // After hook to allow ignoring in `prerender:generate` hook
    if (_route.error) {
      _route.linkedFrom = getLinkParents(_route.route);
      failedRoutes.add(_route);
    }

    // Check if route is skipped or has errors
    if (_route.skip || _route.error) {
      await nitro.hooks.callHook("prerender:route", _route);
      nitro.logger.log(formatPrerenderRoute(_route));
      dataBuff = undefined; // Free memory
      return _route;
    }

    // Write to the disk
    if (claimed) {
      if (claimed.hash === hashContents(dataBuff!)) {
        // Same output (e.g. `/` and `/index.html` of an SPA): the file already holds it
        nitro._prerenderedRoutes!.push(_route);
      } else {
        // Writing again would replace the first route's output with this one, so the
        // build result would depend on which of the two rendered first
        nitro.logger.warn(
          `Routes \`${claimed.route}\` and \`${route}\` both prerender to \`${_route.fileName}\` with different contents. Keeping the output of \`${claimed.route}\`.`
        );
        _route.skip = true;
      }
    } else if (canWriteToDisk(_route) && filePath.startsWith(nitro.options.output.publicDir)) {
      // Claim the file before awaiting, so a concurrent render of a route resolving
      // to the same file sees it as taken
      outputByFile.set(outputKey(filePath), { route, hash: hashContents(dataBuff!) });
      await writeFile(filePath, dataBuff!);
      nitro._prerenderedRoutes!.push(_route);
    } else {
      _route.skip = true;
    }

    // Crawl route links
    if (!_route.error) {
      const crawlLinks =
        (nitro.options.prerender.crawlLinks ?? false) &&
        (isImplicitHTML || routePath.endsWith(".html"));
      const extractedLinks = await extractLinks(
        crawlLinks ? dataBuff!.toString("utf8") : "",
        routePath,
        res,
        crawlLinks,
        nitro.options.baseURL
      );
      for (const _link of extractedLinks) {
        // Crawled links include `baseURL`, while routes (and `ignore` patterns) are relative to it
        const link = withoutBase(_link, nitro.options.baseURL);
        if (canPrerender(link) && !routes.has(link)) {
          if (link !== _link) {
            crawledLinkPaths.set(link, _link);
          }
          routes.add(link);
        }
      }
    }

    await nitro.hooks.callHook("prerender:route", _route);
    nitro.logger.log(formatPrerenderRoute(_route));

    dataBuff = undefined; // Free memory
    return _route;
  };

  nitro.logger.info(
    nitro.options.prerender.crawlLinks
      ? `Prerendering ${routes.size} initial routes with crawler`
      : `Prerendering ${routes.size} routes`
  );

  clearLinkParents();

  // A route whose generation throws (e.g. in a `prerender:generate` hook) is never
  // written, so report it as failed instead of only logging the error (#5033)
  const generateRouteOrFail = async (route: string) => {
    const start = Date.now();
    try {
      return await generateRoute(route);
    } catch (error) {
      const _route: PrerenderRoute = {
        route: safeDecodeURI(route),
        generateTimeMS: Date.now() - start,
        error: {
          status: (error as Partial<HTTPError>)?.status,
          statusText: (error as Partial<HTTPError>)?.statusText,
          message: error instanceof Error ? error.message : String(error),
        },
      };
      _route.linkedFrom = getLinkParents(_route.route);
      failedRoutes.add(_route);
      nitro.logger.log(formatPrerenderRoute(_route));
      throw error;
    }
  };

  await runParallel(routes, generateRouteOrFail, {
    concurrency: nitro.options.prerender.concurrency || 1,
    interval: nitro.options.prerender.interval,
  });

  await prerenderer.close();

  // A route can fail before the pages linking to it are crawled, so refresh afterwards.
  for (const route of failedRoutes) {
    route.linkedFrom = getLinkParents(route.route);
  }

  await nitro.hooks.callHook("prerender:done", {
    prerenderedRoutes: nitro._prerenderedRoutes,
    failedRoutes: [...failedRoutes],
  });

  // Every route failed and nothing was written: fail regardless of `failOnError` (#4591)
  if (failedRoutes.size > 0 && nitro._prerenderedRoutes.length === 0) {
    logPrerenderErrors(nitro, failedRoutes);
    throw new Error(
      `Prerendered 0 routes. All ${failedRoutes.size} route(s) failed, so nothing was written to \`${prettyPath(nitro.options.output.publicDir)}\`.` +
        missingRendererHint(nitro)
    );
  }

  const ignoreStatusCodes = nitro.options.prerender.ignoreStatusCodes || [];
  const fatalRoutes = new Set(
    [...failedRoutes].filter((route) => !ignoreStatusCodes.includes(route.error!.status!))
  );
  if (nitro.options.prerender.failOnError && fatalRoutes.size > 0) {
    logPrerenderErrors(nitro, fatalRoutes);
    throw new Error("Exiting due to prerender errors.", {
      cause: `${fatalRoutes.size} route(s) failed to prerender:\n${formatFailedRoutes(fatalRoutes)}\n\nFix the routes above, add them to \`prerender.ignore\`, add their status codes to \`prerender.ignoreStatusCodes\`, or set \`prerender.failOnError\` to \`false\` to continue the build.`,
    });
  }

  const prerenderTimeInMs = Date.now() - prerenderStartTime;
  nitro.logger.info(
    `Prerendered ${nitro._prerenderedRoutes.length} routes in ${prerenderTimeInMs / 1000} seconds`
  );

  if (nitro.options.compressPublicAssets) {
    await compressPublicAssets(nitro);
  }
}

/** Builder of the prerenderer: `vite` builds use `rolldown` when installed, or run the sources. */
function prerenderBuilder(nitro: Nitro): Nitro["options"]["builder"] {
  if (nitro.options.builder === "vite") {
    return resolveRolldown(nitro.options.rootDir, { paths: viteDepPaths(nitro) })
      ? "rolldown"
      : false;
  }
  return nitro.options.builder;
}

async function startPrerenderer(nitroRenderer: Nitro): Promise<EnvServer> {
  const prerenderer = await createPrerenderer(nitroRenderer);
  // `fetch()` gives up on the worker after ~3s, so wait until it is ready before rendering
  // routes (allowing slow cold imports up to 60s). A worker failing to start closes its runner,
  // which fails the build right away.
  let onClose: ((runner: unknown, cause?: unknown) => void) | undefined;
  try {
    await Promise.race([
      prerenderer.waitForReady(60_000),
      new Promise<never>((_resolve, reject) => {
        onClose = (_runner, cause) =>
          reject(cause ?? new Error("Prerender worker closed before becoming ready"));
        prerenderer.onClose(onClose);
      }),
    ]);
  } catch (error) {
    await prerenderer.close();
    throw error;
  } finally {
    prerenderer.offClose(onClose!);
  }
  return prerenderer;
}

async function createPrerenderer(nitroRenderer: Nitro): Promise<EnvServer> {
  if (nitroRenderer.options.builder === false) {
    const { startUnbundledPrerenderer } = await import("../build/unbundled/prerender.ts");
    return startUnbundledPrerenderer(nitroRenderer);
  }

  await build(nitroRenderer);

  // Import renderer entry
  const serverFilename =
    typeof nitroRenderer.options.rollupConfig?.output?.entryFileNames === "string"
      ? nitroRenderer.options.rollupConfig.output.entryFileNames
      : "index.mjs";
  const serverEntrypoint = resolve(nitroRenderer.options.output.serverDir, serverFilename);

  return new EnvServer({
    runner: "node-worker",
    entry: serverEntrypoint,
  }).start();
}

function logPrerenderErrors(nitro: Nitro, failedRoutes: Set<PrerenderRoute>) {
  nitro.logger.log("\nErrors prerendering:");
  for (const route of failedRoutes) {
    nitro.logger.log(formatPrerenderRoute(route));
  }
  nitro.logger.log("");
}

function missingRendererHint(nitro: Nitro): string {
  if (nitro.options.renderer) {
    return "";
  }
  if (nitro.options.builder === "vite") {
    return " No Vite SSR entry was detected. If the app renders HTML, place `entry-server` in `app/`, `src/` or the project root, or set `environments.ssr.build.rollupOptions.input` in the Vite config.";
  }
  return " No `renderer` is configured. Check that the app has a route or renderer able to serve the prerendered routes.";
}

function safeDecodeURI(route: string): string {
  try {
    return decodeURI(route);
  } catch {
    return route;
  }
}

// `route.data` exposes the underlying `ArrayBuffer`, which Node.js shares between small buffers
function toUnpooledBuffer(value: string | ArrayBuffer): Buffer {
  return Buffer.from(Uint8Array.from(Buffer.from(value as string)).buffer);
}

function hashContents(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function formatFailedRoutes(failedRoutes: Set<PrerenderRoute>) {
  return [...failedRoutes]
    .map((route) => {
      const status = route.error
        ? [route.error.status, route.error.statusText].filter(Boolean).join(" ")
        : "";
      return `  - ${route.route}${status ? ` (${status})` : ""}`;
    })
    .join("\n");
}
