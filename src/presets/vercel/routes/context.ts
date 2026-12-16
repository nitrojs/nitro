import type { Nitro, NormalizedRouteRules } from "nitro/types";
import { routeToRegExp } from "rou3";
import { joinURL } from "ufo";
import { sortRoutes } from "../../_utils/routes.ts";
import { type OptOut, getOptOutPaths, getOptOuts } from "./redirects.ts";

// h3 ProxyOptions that Vercel CDN rewrites cannot handle at the edge.
// https://vercel.com/docs/rewrites
const UNSUPPORTED_PROXY_OPTIONS = [
  "headers", // headers added to the outgoing request to the upstream
  "forwardHeaders",
  "filterHeaders",
  "fetchOptions",
  "cookieDomainRewrite",
  "cookiePathRewrite",
  "onResponse",
] as const;

/** Route rules as the `config.json` route builders share them. */
export interface RouteContext {
  /** Route rules, sorted from the most to the least specific. */
  rules: [string, NormalizedRouteRules][];
  /** Regex of a route rule key or handler route, under the baseURL. */
  routeSrc: (route: string) => RegExp;
  /** Proxy rules offloaded to Vercel CDN rewrites. */
  cdnProxyPaths: Set<string>;
  /** Redirect rules offloaded to Vercel CDN redirects, with the opted out paths of each. */
  cdnRedirectPaths: Map<string, OptOut[]>;
}

export function createRouteContext(nitro: Nitro): RouteContext {
  const rules = sortRoutes(Object.keys(nitro.options.routeRules)).map(
    (path) => [path, nitro.options.routeRules[path]] as [string, NormalizedRouteRules]
  );

  // Route rule keys and handler routes are relative to the baseURL, as at runtime
  const routeSrc = (route: string) => routeToRegExp(joinURL(nitro.options.baseURL, route));

  // Determine which proxy rules can be offloaded to Vercel CDN rewrites
  const cdnProxyPaths = new Set(
    rules
      .filter(([_, routeRules]) => routeRules.proxy && canUseVercelRewrite(routeRules.proxy))
      .map(([path]) => path)
  );

  const optOuts = getOptOuts(rules, { baseURL: nitro.options.baseURL, routeSrc });

  // Determine which redirect rules can be offloaded to Vercel CDN redirects,
  // and the opted out paths to keep out of each
  const cdnRedirectPaths = new Map<string, OptOut[]>();
  for (const [path, routeRules] of rules) {
    if (
      !routeRules.redirect ||
      cdnProxyPaths.has(path) ||
      hasQueryWildcard(routeRules.redirect.to)
    ) {
      continue;
    }
    const optOutPaths = getOptOutPaths(path, optOuts);
    if (optOutPaths) {
      cdnRedirectPaths.set(path, optOutPaths);
    }
  }

  return { rules, routeSrc, cdnProxyPaths, cdnRedirectPaths };
}

/**
 * Check if a proxy rule can be offloaded to a Vercel CDN rewrite.
 * A proxy is eligible when it targets an external URL and uses no
 * ProxyOptions that Vercel's routing layer cannot handle at the edge.
 */
export function canUseVercelRewrite(proxy: NormalizedRouteRules["proxy"]): proxy is { to: string } {
  if (!proxy || !proxy.to) {
    return false;
  }
  // Must be an external URL
  if (!/^https?:\/\//.test(proxy.to.replace(/\/\*\*$/, ""))) {
    return false;
  }
  if (hasQueryWildcard(proxy.to)) {
    return false;
  }
  // Must not use any ProxyOptions unsupported by Vercel rewrites
  for (const key of UNSUPPORTED_PROXY_OPTIONS) {
    if ((proxy as any)[key] !== undefined) {
      return false;
    }
  }
  return true;
}

/**
 * Whether `**` is interpolated into the query or fragment of a `redirect` or
 * `proxy` target. Vercel encodes such a capture unlike h3 (`+` becomes a space
 * and `&` starts a new param), so these rules are left to the server function.
 */
export function hasQueryWildcard(to: string): boolean {
  const index = to.search(/[?#]/);
  return index !== -1 && to.includes("**", index);
}
