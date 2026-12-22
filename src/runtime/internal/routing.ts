import type { ComposedMiddleware, H3Route, Middleware } from "h3";
import type { MatchedRoute } from "rou3";
import { composeMiddleware, HTTPError } from "h3";

// IMPORTANT: `#nitro/virtual/app` imports this module, so it must not import `./app.ts` (directly or
// not): bundlers can deadlock on a circular import when a plugin uses top-level await.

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

// Nitro's own wrappers are not user middleware: opt them out of `h3/tracing`
// so they do not add anonymous spans around the whole downstream chain.
export function markUntraced(middleware: Middleware): Middleware {
  (middleware as Middleware & { __traced__?: boolean }).__traced__ = true;
  return middleware;
}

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
