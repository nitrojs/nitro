import type { DeepReadonly, NitroApp, ResolvedRouteRules } from "nitro/types";
import type { ServerRequest } from "srvx";
import type { ComposedMiddleware, H3Route, Middleware, WebSocketHooks } from "h3";
import type { MatchedRoute } from "rou3";
import { composeMiddleware, HTTPError } from "h3";
import { HookableCore } from "./hookable.ts";
import type { MatchedRouteRules } from "h3/rules";
import { createMatcherFromFind, memoizeRouteRulesMatcher } from "h3/rules";
import { createSubRequest, type FetchContext } from "./sub-request.ts";

// IMPORTANT: virtual imports and user code should be imported last to avoid initialization order issues
import { findRouteRules } from "#nitro/virtual/routing";
import { createNitroApp, initNitroPlugins } from "#nitro/virtual/app";

declare global {
  var __nitro__:
    | Partial<Record<"default" | "prerender" | (string & {}), NitroApp | undefined>>
    | undefined;
}

const APP_ID = import.meta.prerender ? "prerender" : "default";

export function useNitroApp(): NitroApp {
  let instance: NitroApp | undefined = (useNitroApp as any)._instance;
  if (instance) {
    return instance;
  }
  instance = (useNitroApp as any)._instance = createNitroApp();
  globalThis.__nitro__ = globalThis.__nitro__ || {};
  globalThis.__nitro__[APP_ID] = instance;
  initNitroPlugins(instance);
  return instance;
}

export function useNitroHooks(): NonNullable<NitroApp["hooks"]> &
  Pick<HookableCore, "callHookSettled"> {
  const nitroApp = useNitroApp();
  const hooks = nitroApp.hooks as
    | (NonNullable<NitroApp["hooks"]> & Pick<HookableCore, "callHookSettled">)
    | undefined;
  if (hooks) {
    return hooks;
  }
  const created = new HookableCore();
  nitroApp.hooks = created;
  return created;
}

/**
 * Call a route of the Nitro app in-process.
 *
 * @param context Context of the request, or the current request (`event.req`) or event to inherit
 *   its context, `runtime` (without `runtime.node`), `waitUntil` and `ip` from. Only the context is
 *   inherited when `resource` is a `Request` passed without `init`.
 */
export function serverFetch(
  resource: string | URL | Request,
  init?: RequestInit,
  context?: FetchContext
): Promise<Response> {
  const req = createSubRequest(resource, init, context);
  const appHandler = useNitroApp().fetch;
  try {
    return Promise.resolve(appHandler(req));
  } catch (error) {
    return Promise.reject(error);
  }
}

// crossws' wire format for handing WebSocket hooks off on the *request*, written
// by h3's `defineWebSocketHandler()`. Read as a bare registry symbol rather than
// via `getWebSocketHooks()` so core runtime keeps no import of `crossws`.
const kWebSocketHooks: unique symbol = /* @__PURE__ */ Symbol.for("crossws.hooks");

export async function resolveWebsocketHooks(req: ServerRequest): Promise<Partial<WebSocketHooks>> {
  // The `crossws` property on the response is best-effort only: any staged
  // response header (a `headers` route rule, CORS, ...) makes h3 rebuild the
  // response, and a rebuild carries none of the original's own properties.
  const res = (await serverFetch(req)) as Response & { crossws?: Partial<WebSocketHooks> };
  const carrier = req as unknown as Record<symbol, Partial<WebSocketHooks> | undefined> & {
    context?: Record<symbol, Partial<WebSocketHooks> | undefined>;
  };
  const hooks = res.crossws ?? carrier[kWebSocketHooks] ?? carrier.context?.[kWebSocketHooks];
  if (hooks && (res.ok || res.status === 101 || res.status === 426)) {
    return hooks;
  }
  return { upgrade: () => res };
}

/**
 * Call a route of the Nitro app in-process for paths starting with `/`, or use global `fetch` otherwise.
 *
 * @param context Context of an in-process request, or the current request (`event.req`) or event to
 *   inherit its context, `runtime` (without `runtime.node`), `waitUntil` and `ip` from.
 */
export function fetch(
  resource: string | URL | Request,
  init?: RequestInit,
  context?: FetchContext
): Promise<Response> {
  if (typeof resource === "string" && resource.charCodeAt(0) === 47) {
    return serverFetch(resource, init, context);
  }
  resource = (resource as any)._request || resource; // unwrap srvx request
  return globalThis.fetch(resource, init);
}

/**
 * Get the resolved route rules for a method and pathname.
 *
 * `routeRules` holds the merged options by rule name, `matchedRules` the same
 * rules with the most specific pattern (`route`) each one came from.
 *
 * The result is memoized and shared between requests, so it is deeply frozen.
 */
export function getRouteRules(
  method: string,
  pathname: string
): DeepReadonly<{ routeRules: ResolvedRouteRules; matchedRules: MatchedRouteRules }> {
  return matchRouteRules(method, pathname);
}

/**
 * Middleware that runs the route-rule middleware (`redirect`, `headers`,
 * `cors`, ...) matched for the current request, except `cache` (see
 * `createCacheRuleMiddleware`). The composed chain is cached per memoized
 * match, so each distinct match is composed once.
 *
 * `event.context.routeRules` and `event.context.matchedRules` are assigned
 * earlier, from `~findRoute`, so they are populated for every middleware
 * regardless of its position in the chain.
 */
export function createRouteRulesMiddleware(): Middleware {
  const middleware: Middleware = (event, next) => {
    const { rules, cache } = resolveRouteRuleChains(event.req.method, event.url.pathname);
    if (cache) {
      (event as CacheRuleCarrier)[kCacheRule] = cache;
    }
    return rules ? rules(event, next as any) : next();
  };
  return markUntraced(middleware);
}

/**
 * Middleware that runs the `cache` route rule matched for the current request.
 * The rule dispatches the matched route handler itself, so it is registered
 * after global and routed middleware for them to run on cached routes too.
 *
 * The rule is matched by `createRouteRulesMiddleware`, on the same pathname as
 * the other rules, even if a middleware rewrites `event.url` in between.
 */
export function createCacheRuleMiddleware(): Middleware {
  const middleware: Middleware = (event, next) => {
    const cache = (event as CacheRuleCarrier)[kCacheRule];
    return cache ? cache(event, next) : next();
  };
  return markUntraced(middleware);
}

/**
 * Middleware that runs the routed (`server/middleware/**` with a route)
 * middleware matched for the current request. Chains are cached by the identity
 * of the matched handlers (a trie keyed on the router's stable data slots), so
 * the cache is bounded by the number of distinct match combinations rather than
 * by request pathnames.
 */
export function createRoutedMiddleware(
  findRoutedMiddleware: (method: string, pathname: string) => RoutedMatch[]
): Middleware {
  const root: RoutedChainNode = { children: new Map() };
  const middleware: Middleware = (event, next) => {
    const matched = findRoutedMiddleware(event.req.method, event.url.pathname);
    if (matched.length === 0) {
      return next();
    }
    (event as RoutedMatchesCarrier)[kRoutedMatches] = matched;
    let node = root;
    for (const { data } of matched) {
      let child = node.children.get(data);
      if (!child) {
        child = { children: new Map() };
        node.children.set(data, child);
      }
      node = child;
    }
    return (node.chain ??= composeMiddleware(matched.map(withMiddlewareParams)))(
      event,
      next as any
    );
  };
  return markUntraced(middleware);
}

// `~findRoute` fallback: `405` with an `Allow` header when the path is routed
// only for other `methods` (a method-agnostic route would have matched already).
export function createMethodNotAllowedMatcher(
  findRoute: (method: string, pathname: string) => unknown,
  methods: string[]
): (method: string, pathname: string) => MatchedRoute<H3Route> | undefined {
  return (method, pathname) => {
    let allow: string | undefined;
    for (const m of methods) {
      if (m !== method && findRoute(m, pathname)) {
        allow = allow ? `${allow}, ${m}` : m;
      }
    }
    if (!allow) {
      return;
    }
    // Returned rather than thrown: h3 handles it the same, without the unwinding cost
    return {
      data: {
        handler: () =>
          new HTTPError({
            status: 405,
            statusText: "Method Not Allowed",
            message: `Method ${method} is not allowed for ${pathname} (allowed: ${allow})`,
            headers: { allow },
          }),
      },
    };
  };
}

let _matchRouteRules: ReturnType<typeof createMatcherFromFind> | undefined;

function matchRouteRules(
  method: string,
  pathname: string
): {
  routeRules: ResolvedRouteRules;
  matchedRules: MatchedRouteRules;
  routeRuleMiddleware: Middleware[];
} {
  return (_matchRouteRules ??= createFrozenMatcher())(method, pathname);
}

// Matches are shared between requests. Freezing before memoization runs once per
// memoized match, and `options` shared by several matches are frozen only once.
function createFrozenMatcher(): ReturnType<typeof createMatcherFromFind> {
  const match = createMatcherFromFind(findRouteRules);
  return memoizeRouteRulesMatcher((method, pathname) => deepFreeze(match(method, pathname)));
}

function deepFreeze<T extends object>(obj: T): T {
  if (!Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const key in obj) {
      const value = obj[key];
      if (value && typeof value === "object") {
        deepFreeze(value);
      }
    }
  }
  return obj;
}

const kCacheRule: unique symbol = /* @__PURE__ */ Symbol("nitro.cacheRule");

type CacheRuleCarrier = { [kCacheRule]?: Middleware };

const _routeRuleChains = /* @__PURE__ */ new WeakMap<Middleware[], RouteRuleChains>();

function resolveRouteRuleChains(method: string, pathname: string): RouteRuleChains {
  const { matchedRules, routeRuleMiddleware } = matchRouteRules(method, pathname);
  if (routeRuleMiddleware.length === 0) {
    return {};
  }
  let chains = _routeRuleChains.get(routeRuleMiddleware);
  if (!chains) {
    // `cache` has the highest `order` of the rule handlers, so it is always last
    const hasCache = !!matchedRules.cache?.handler;
    const rules = hasCache ? routeRuleMiddleware.slice(0, -1) : routeRuleMiddleware;
    chains = {
      rules: rules.length > 0 ? composeMiddleware(rules) : undefined,
      cache: hasCache ? routeRuleMiddleware.at(-1) : undefined,
    };
    _routeRuleChains.set(routeRuleMiddleware, chains);
  }
  return chains;
}

type RouteRuleChains = {
  rules?: ComposedMiddleware;
  cache?: Middleware;
};

type RoutedMatch = { data: Middleware; params?: Record<string, string> };

const kRoutedMatches: unique symbol = /* @__PURE__ */ Symbol("nitro.routedMatches");

type RoutedMatchesCarrier = { [kRoutedMatches]?: RoutedMatch[] };

// Chains are shared across requests: read the params of the current match at
// `index`, and merge them before the middleware runs (as h3's `app.use(route)`).
function withMiddlewareParams({ data }: RoutedMatch, index: number): Middleware {
  return (event, next) => {
    const params = (event as RoutedMatchesCarrier)[kRoutedMatches]?.[index]?.params;
    // rou3 returns empty params for `/**` at its base path, h3 sets none.
    // Params are created per match: the first set is used as is, without a copy.
    for (const _ in params) {
      const prev = event.context.middlewareParams;
      event.context.middlewareParams = prev ? { ...prev, ...params } : params;
      break;
    }
    return data(event, next);
  };
}

type RoutedChainNode = {
  children: Map<object, RoutedChainNode>;
  chain?: ComposedMiddleware;
};

// Nitro's own wrappers are not user middleware: opt them out of `h3/tracing`
// so they do not add anonymous spans around the whole downstream chain.
function markUntraced(middleware: Middleware): Middleware {
  (middleware as Middleware & { __traced__?: boolean }).__traced__ = true;
  return middleware;
}
