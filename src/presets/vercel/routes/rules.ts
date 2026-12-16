import { defu } from "defu";
import type { ProxyRuleOptions, RedirectRuleOptions } from "nitro/types";
import { catchAllRef, hasHeaders, parseRouteKey } from "../../_utils/routes.ts";
import type { RouteContext } from "./context.ts";
import { excludePaths } from "./redirects.ts";

/**
 * Header-only rules, and the headers of CDN redirects for the paths they skip,
 * from the least to the most specific.
 */
export function getHeaderRoutes(ctx: RouteContext) {
  const { rules, routeSrc, cdnProxyPaths, cdnRedirectPaths } = ctx;
  return rules
    .filter(
      ([path, routeRules]) =>
        hasHeaders(routeRules) &&
        !cdnProxyPaths.has(path) &&
        (cdnRedirectPaths.get(path)?.some((optOut) => optOut.atTarget) ?? true)
    )
    .reverse()
    .map(([path, routeRules]) => {
      const { path: route, methods } = parseRouteKey(path);
      return {
        src: routeSrc(route).source,
        ...(methods && { methods }),
        headers: routeRules.headers,
        continue: true,
      };
    });
}

/**
 * Redirect and proxy rules, from the most to the least specific: CDN rewrites
 * and redirects, and a route without `dest` for those left to the server function.
 */
export function getRedirectAndProxyRoutes(ctx: RouteContext) {
  const { rules, routeSrc, cdnProxyPaths, cdnRedirectPaths } = ctx;
  return rules.flatMap(([path, routeRules]) => {
    const { path: pattern, methods } = parseRouteKey(path);
    const src = routeSrc(pattern);
    if (cdnProxyPaths.has(path)) {
      const route: Record<string, any> = {
        src: src.source,
        ...(methods && { methods }),
        dest: (routeRules.proxy as ProxyRuleOptions).to.replaceAll("**", catchAllRef(src)),
      };
      if (hasHeaders(routeRules)) {
        route.headers = routeRules.headers;
      }
      return [route];
    }
    const optOutPaths = cdnRedirectPaths.get(path);
    if (optOutPaths) {
      const redirect = routeRules.redirect as RedirectRuleOptions;
      let route = {
        src: excludePaths(
          src,
          optOutPaths.map((optOut) => optOut.src)
        ),
        ...(methods && { methods }),
        status: redirect.status,
        headers: {
          Location: redirect.to.replaceAll("**", catchAllRef(src)),
        },
      };
      if (hasHeaders(routeRules)) {
        route = defu(route, { headers: routeRules.headers });
      }
      return [route];
    }
    return routeRules.redirect || routeRules.proxy
      ? [{ src: src.source, ...(methods && { methods }) }]
      : [];
  });
}
