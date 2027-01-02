import { readdirSync, statSync } from "node:fs";
import type { Nitro, NitroEventHandler, NormalizedRouteRules } from "nitro/types";
import type { RouterContext } from "rou3";
import type { CompileRouterToStringOptions } from "rou3/compiler";

import { join } from "pathe";
import { runtimeDir } from "#nitro/meta";
import { normalizeRoute } from "h3";
import { addRoute, createRouter, findRoute, findAllRoutes } from "rou3";
import { compileRouterToString } from "rou3/compiler";
import { joinURL, withBase } from "ufo";
import { hash } from "./utils/hash.ts";
import { isPrefixedPublicAssetDir } from "./config/resolvers/assets.ts";

const isGlobalMiddleware = (h: NitroEventHandler) => !h.method && (!h.route || h.route === "/**");

export function initNitroRouting(nitro: Nitro) {
  const envConditions = new Set(
    [
      nitro.options.dev ? "dev" : "prod",
      nitro.options.preset,
      nitro.options.preset === "nitro-prerender" ? "prerender" : undefined,
    ].filter(Boolean) as string[]
  );
  const matchesEnv = (h: NitroEventHandler) => {
    const hEnv = Array.isArray(h.env) ? h.env : [h.env];
    const envs = hEnv.filter(Boolean) as string[];
    return envs.length === 0 || envs.some((env) => envConditions.has(env));
  };

  type MaybeArray<T> = T | T[];
  const routes = new Router<MaybeArray<NitroEventHandler & { _importHash: string }>>(
    nitro.options.baseURL
  );

  // Matched with route *patterns* at build time (presets), never with a request
  // path — the runtime rules matcher is compiled from `options.routeRules` by
  // `h3/rules` itself.
  const routeRules = new Router<NormalizedRouteRules & { _route: string }>(nitro.options.baseURL, {
    normalize: false,
  });

  // Matched for WebSocket upgrade requests only, before `routes`
  const webSocketRoutes = new Router<NitroEventHandler & { _importHash: string }>(
    nitro.options.baseURL
  );

  const globalMiddleware: (NitroEventHandler & { _importHash: string })[] = [];

  const routedMiddleware = new Router<NitroEventHandler & { _importHash: string }>(
    nitro.options.baseURL
  );

  // `sync` runs several times in dev: warn about each shadowed route only once
  const warnedShadows = new Set<string>();

  const sync = () => {
    // Update route rules
    routeRules._update(
      Object.entries(nitro.options.routeRules).map(([route, data]) => ({
        route,
        method: "",
        data: {
          ...data,
          _route: route,
        },
      }))
    );

    // Update routes
    const _routes = dedupeRoutes(nitro, {
      warned: warnedShadows,
      entries: [
        ...Object.entries(nitro.options.routes).flatMap(([route, handler]) => {
          if (typeof handler === "string") {
            handler = { handler };
          }
          return {
            handler: { ...handler, route, middleware: false } as NitroEventHandler,
            source: "routes" as const,
          };
        }),
        ...nitro.options.handlers.map((handler) => ({ handler, source: "handlers" as const })),
        ...nitro.scannedHandlers.map((handler) => ({ handler, source: "scan" as const })),
      ].filter(({ handler }) => handler && !handler.middleware && matchesEnv(handler)),
    });
    if (nitro.options.serverEntry && nitro.options.serverEntry.handler) {
      _routes.push({
        route: "/**",
        lazy: false,
        format: nitro.options.serverEntry.format,
        handler: nitro.options.serverEntry.handler,
      });
    }
    if (nitro.options.renderer?.handler) {
      _routes.push({
        route: "/**",
        lazy: true,
        handler: nitro.options.renderer?.handler,
      });
    }
    routes._update(
      _routes
        .filter((h) => !h.ws)
        .map((h) => ({
          ...h,
          method: h.method || "",
          data: handlerWithImportHash(h),
        })),
      { merge: true, headFromGet: true }
    );
    webSocketRoutes._update(
      _routes.filter((h) => h.ws).map((h) => ({ ...h, method: "", data: handlerWithImportHash(h) }))
    );

    // Update middleware
    const _middleware = [...nitro.scannedHandlers, ...nitro.options.handlers].filter(
      (h) => h && h.middleware && matchesEnv(h)
    );
    if (nitro.options.serveStatic) {
      if (shouldServeStatic(nitro)) {
        _middleware.unshift({
          route: "/**",
          middleware: true,
          handler: join(runtimeDir, "internal/static"),
        });
      }
    } else {
      for (const asset of nitro.options.publicAssets) {
        if (!isPrefixedPublicAssetDir(asset)) {
          continue;
        }
        _middleware.unshift({
          route: joinURL(asset.baseURL, ":path+"),
          method: "GET",
          middleware: true,
          handler: join(runtimeDir, "internal/static-missing"),
        });
      }
    }
    globalMiddleware.splice(
      0,
      globalMiddleware.length,
      ..._middleware.filter((h) => isGlobalMiddleware(h)).map((m) => handlerWithImportHash(m))
    );
    routedMiddleware._update(
      _middleware
        .filter((h) => !isGlobalMiddleware(h))
        .flatMap((h) => {
          const route = { ...h, method: h.method || "", data: handlerWithImportHash(h) };
          // `HEAD` requests are served by `GET` routes, so they run `GET` middleware too
          return route.method.toUpperCase() === "GET" && h.head !== false
            ? [route, { ...route, method: "HEAD" }]
            : [route];
        })
    );
  };

  nitro.routing = Object.freeze({
    sync,
    routes,
    webSocketRoutes,
    routeRules,
    globalMiddleware,
    routedMiddleware,
    hasRoute: (method, url) =>
      nitro._devHasRoute
        ? nitro._devHasRoute(method, url)
        : matchNitroRoute(nitro, method, url).explicit,
  });
}

/**
 * Match a request `url` (with or without the Nitro `baseURL`) against `nitro.routing.routes`.
 * `HEAD` falls back to `GET` routes. `explicit` is `true` for a route other than a root catch-all.
 */
export function matchNitroRoute(
  nitro: Nitro,
  method: string,
  url: string
): { handlers: NitroEventHandler[]; explicit: boolean } {
  method = method.toUpperCase();
  const pathname = new URL(withBase(url, nitro.options.baseURL), "http://localhost").pathname;
  let match = nitro.routing.routes.match(method, pathname);
  // A `GET` route with `head: false` does not match `HEAD`, but the request is still Nitro's (`405`)
  if (method === "HEAD" && !(match && !Array.isArray(match) && match.method)) {
    match = nitro.routing.routes.match("GET", pathname);
  }
  const handlers = match ? (Array.isArray(match) ? match : [match]) : [];
  // `nitro.routing.routes` always includes the SSR catch-all `/**` in SSR apps. A root-level user
  // catch-all (`routes/[...].ts` -> `/**`, `routes/[...slug].ts` -> `/:slug(.*)`) is as
  // authoritative, so both forms are not explicit; prefixed splat routes (`/api/photos/**`) are.
  return { handlers, explicit: handlers.some((h) => h?.route && !isCatchAllRoute(h.route)) };
}

export function syncStaticMiddleware(nitro: Nitro) {
  if (!nitro.options?.serveStatic || !nitro.routing?.globalMiddleware) {
    return;
  }
  const staticHandler = join(runtimeDir, "internal/static").replace(/\\/g, "/");
  const index = nitro.routing.globalMiddleware.findIndex((h) => h.handler === staticHandler);
  if (shouldServeStatic(nitro)) {
    if (index === -1) {
      nitro.routing.globalMiddleware.unshift(
        handlerWithImportHash({
          route: "/**",
          middleware: true,
          handler: staticHandler,
        })
      );
    }
  } else if (index !== -1) {
    nitro.routing.globalMiddleware.splice(index, 1);
  }
}

function isCatchAllRoute(route: string) {
  return route === "/**" || route.startsWith("/**:") || /^\/:\w+\(\.\*\)$/.test(route);
}

function handlerWithImportHash(h: NitroEventHandler) {
  // Handlers registered after options are resolved may still use windows separators
  const handler = h.handler.replace(/\\/g, "/");
  const id = (h.lazy ? "_lazy_" : "_") + hash(handler);
  return { ...h, handler, _importHash: id };
}

type RouteSource = "routes" | "handlers" | "scan";

/**
 * Drop route handlers whose pattern and method are already registered.
 *
 * rou3 serves the first registration of a pattern, so later ones would still be
 * imported into the routing module without ever matching. Catch-all handlers are
 * kept: `mergeCatchAll` combines them into one multi-handler. HTTP and WebSocket
 * handlers may share a path, so they are deduplicated separately.
 */
function dedupeRoutes(
  nitro: Nitro,
  opts: {
    entries: { handler: NitroEventHandler; source: RouteSource }[];
    warned: Set<string>;
  }
): NitroEventHandler[] {
  const routes: NitroEventHandler[] = [];
  const registered = new Map<string, NitroEventHandler>();
  for (const { handler, source } of opts.entries) {
    if (!handler.route || handler.route === "/**") {
      routes.push(handler);
      continue;
    }
    const key = handler.ws
      ? `ws ${handler.route}`
      : `http ${handler.method?.toUpperCase() || ""} ${handler.route}`;
    const previous = registered.get(key);
    if (previous) {
      const message = `Route \`${key.split(" ").slice(1).join(" ").trim()}\` from ${sourceLabel(source)} (\`${handler.handler}\`) is shadowed by \`${previous.handler}\` and will not be registered.`;
      if (nitro.options.dev && !opts.warned.has(message)) {
        opts.warned.add(message);
        nitro.logger.warn(message);
      }
      continue;
    }
    registered.set(key, handler);
    routes.push(handler);
  }
  return routes;
}

function sourceLabel(source: RouteSource) {
  return source === "scan" ? "filesystem routing" : `\`${source}\` config`;
}

// --- Router ---

export interface Route<T = unknown> {
  route: string;
  method: string;
  data: T;
  /** Set to `false` to not also match `HEAD` requests with this `GET` route (see `headFromGet`). */
  head?: boolean;
}

export interface RouterOptions {
  /**
   * Normalize each pattern into the shape of the `event.url.pathname` it will be
   * matched against (percent-encoding, needless-escape decoding, dot segments),
   * mirroring what h3 does in its own `on()`.
   *
   * Turn this off for a router that is matched with another *pattern* rather
   * than with a request path — the two sides would otherwise normalize
   * differently and stop matching.
   *
   * @default true
   */
  normalize?: boolean;
}

export class Router<T> {
  _routes?: Route<T>[];
  _router?: RouterContext<T>;
  /**
   * Cached output of {@link compileToString}, invalidated by {@link _update}.
   *
   * Only one result is cached: each Router instance must always be compiled with
   * the same `opts`. Compiling one instance with differing `opts` would silently
   * return the first result, since `opts` holds a `serialize` closure and is
   * therefore not hashable into a cache key.
   */
  _compiled?: string;
  _baseURL: string;
  _normalize: boolean;

  constructor(baseURL?: string, opts?: RouterOptions) {
    this._normalize = opts?.normalize !== false;
    this._update([]);
    this._baseURL = baseURL ? (this._normalize ? normalizeRoute(baseURL) : baseURL) : "";
    if (this._baseURL.endsWith("/")) {
      this._baseURL = this._baseURL.slice(0, -1);
    }
  }

  get routes() {
    return this._routes!;
  }

  /**
   * @param opts.merge Merge the method-agnostic catch-all handlers of the base URL.
   * @param opts.headFromGet Also match `HEAD` requests with `GET` routes, unless a `HEAD`
   *   route has the same pattern or the (first) `GET` route of the pattern sets `head: false`. Only the compiled matcher
   *   gets the `HEAD` copies: {@link routes} stays as registered.
   */
  _update(routes: Route<T>[], opts?: { merge?: boolean; headFromGet?: boolean }) {
    this._routes = routes;
    this._router = createRouter<T>();
    this._compiled = undefined;
    const patterns = routes.map((route) =>
      this._normalize ? normalizeRoute(route.route) : route.route
    );
    for (let i = 0; i < routes.length; i++) {
      addRoute(this._router, routes[i].method, this._baseURL + patterns[i], routes[i].data);
    }
    if (opts?.headFromGet) {
      // A pattern is skipped once handled: rou3 serves the first `GET` route of a pattern
      const handled = new Set(patterns.filter((_, i) => routes[i].method.toUpperCase() === "HEAD"));
      for (let i = 0; i < routes.length; i++) {
        const route = routes[i];
        if (route.method.toUpperCase() !== "GET" || handled.has(patterns[i])) {
          continue;
        }
        handled.add(patterns[i]);
        if (route.head !== false) {
          addRoute(this._router, "HEAD", this._baseURL + patterns[i], route.data);
        }
      }
    }
    if (opts?.merge) {
      mergeCatchAll(this._router, this._baseURL);
    }
  }

  hasRoutes() {
    return this._routes!.length > 0;
  }

  compileToString(opts?: CompileRouterToStringOptions<T>) {
    if (this._compiled) {
      return this._compiled;
    }
    this._compiled = compileRouterToString(this._router!, opts);

    // TODO: Upstream to rou3 compiler
    const onlyWildcard =
      this.routes.length === 1 && this.routes[0].route === "/**" && this.routes[0].method === "";
    if (onlyWildcard) {
      // Optimize for single wildcard route
      const data = (opts?.serialize || JSON.stringify)(this.routes[0].data);
      const base = this._baseURL;
      let retCode = `{data,params:w?{"0":w,_:w}:{}}`;
      if (opts?.matchAll) {
        retCode = `[${retCode}]`;
      }
      const guardCode = base
        ? `if(p!==${JSON.stringify(base)}&&!p.startsWith(${JSON.stringify(base + "/")})){return ${opts?.matchAll ? "[]" : "undefined"};}`
        : "";
      this._compiled = /* js */ `/* @__PURE__ */ (() => {const data=${data};return ((_m, p)=>{${guardCode}if(p.charCodeAt(p.length-1)===47)p=p.slice(0,-1);const w=p.slice(${base.length + 1});return ${retCode};})})()`;
    }

    return this._compiled;
  }

  match(method: string, path: string): undefined | T {
    return findRoute(this._router!, method, this._lookupPath(path))?.data;
  }

  matchAll(method: string, path: string): T[] {
    // Returns from less specific to more specific matches
    return findAllRoutes(this._router!, method, this._lookupPath(path)).map((route) => route.data);
  }

  _lookupPath(path: string) {
    // rou3 percent-encodes the literal text of registered patterns, so a pattern
    // used as a lookup path needs the same encoding as a request pathname.
    return this._normalize ? path : encodePattern(path);
  }
}

function mergeCatchAll(router: RouterContext<unknown>, baseURL: string) {
  let node: RouterContext<unknown>["root"] | undefined = router.root;
  for (const segment of baseURL.split("/")) {
    if (!segment) {
      continue;
    }
    node = node?.static?.[segment];
    if (!node) {
      return;
    }
  }
  const handlers = node?.wildcard?.methods?.[""];
  if (!handlers || handlers.length < 2) {
    return;
  }
  handlers.splice(0, handlers.length, {
    ...handlers[0],
    data: handlers.map((h) => h.data),
  });
}

function encodePattern(pattern: string) {
  // Mirrors rou3's literal encoding, leaving its `?`, `{` and `}` syntax as is.
  // eslint-disable-next-line no-control-regex
  return pattern.replace(/[\0- "#<>^`\x7F-\uFFFC]+/g, (run) =>
    encodeURIComponent(run.replace(/[\uD800-\uDFFF]/gu, "\uFFFD"))
  );
}

function shouldServeStatic(nitro: Nitro): boolean {
  if (nitro.options.dev || nitro.options.publicAssets.some(isPrefixedPublicAssetDir)) {
    return true;
  }
  const publicDir = nitro.options.output?.publicDir;
  return !!publicDir && hasFiles(publicDir);
}

function hasFiles(dir: string): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (hasFiles(join(dir, entry.name))) {
        return true;
      }
      continue;
    }
    if (entry.isSymbolicLink()) {
      try {
        if (statSync(join(dir, entry.name)).isDirectory()) {
          if (hasFiles(join(dir, entry.name))) {
            return true;
          }
          continue;
        }
      } catch {
        continue;
      }
    }
    return true;
  }
  return false;
}
