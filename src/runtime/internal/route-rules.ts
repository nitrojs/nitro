import type { ResolvedRouteRules } from "nitro/types";
import type { ComposedMiddleware, Middleware } from "h3";
import type { MatchedRouteRules } from "h3/rules";
import { composeMiddleware } from "h3";
import { createMatcherFromFind, memoizeRouteRulesMatcher } from "h3/rules";
import { markUntraced } from "./routing.ts";

// IMPORTANT: `#nitro/virtual/app` imports this module, so it must not import `./app.ts` (directly or
// not): bundlers can deadlock on a circular import when a plugin uses top-level await.
import { findRouteRules } from "#nitro/virtual/routing";

/**
 * Get the resolved route rules for a method and pathname.
 *
 * The result is memoized and shared, so treat it as read-only.
 */
export function getRouteRules(
  method: string,
  pathname: string
): { routeRules: ResolvedRouteRules } {
  return matchRouteRules(method, pathname);
}

/**
 * Middleware that runs the route-rule middleware (`redirect`, `headers`,
 * `cors`, ...) matched for the current request, except `cache` (see
 * `createCacheRuleMiddleware`). The composed chain is cached per memoized
 * match, so each distinct match is composed once.
 *
 * `event.context.routeRules` is assigned earlier, from `~findRoute`, so it is
 * populated for every middleware regardless of its position in the chain.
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

let _matchRouteRules: ReturnType<typeof createMatcherFromFind> | undefined;

function matchRouteRules(
  method: string,
  pathname: string
): {
  routeRules: ResolvedRouteRules;
  matchedRules: MatchedRouteRules;
  routeRuleMiddleware: Middleware[];
} {
  return (_matchRouteRules ??= memoizeRouteRulesMatcher(createMatcherFromFind(findRouteRules)))(
    method,
    pathname
  );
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
