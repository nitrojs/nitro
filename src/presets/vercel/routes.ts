import { existsSync } from "node:fs";
import type {
  Nitro,
  NormalizedRouteRules,
  ProxyRuleOptions,
  PublicAssetDir,
  RedirectRuleOptions,
} from "nitro/types";
import { join } from "pathe";
import { routeToRegExp } from "rou3";
import { joinURL, withLeadingSlash } from "ufo";
import { escapeRegExp } from "../../utils/regex.ts";
import { isPrefixedPublicAssetDir } from "../../config/resolvers/assets.ts";
import { getPublicAssetCorsHeaders } from "../_utils/cors.ts";
import { type OptOut, excludePaths, getOptOutPaths, getOptOuts } from "../_utils/redirects.ts";
import { hasHeaders, parseRouteKey, resolveCatchAllTarget, sortRoutes } from "../_utils/routes.ts";
import {
  FALLBACK_ROUTE,
  ISR_SUFFIX,
  type ObservabilityRoute,
  createTriggeredRouteMatcher,
  getFunctionRules,
  normalizeRouteDest,
} from "./functions.ts";
import { getHeaderScopes } from "./headers.ts";
import { ISR_URL_PARAM } from "./runtime/isr.ts";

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
  /** Proxy rules offloaded to Vercel CDN rewrites, with the opted out paths of each. */
  cdnProxyPaths: Map<string, OptOut[]>;
  /** Redirect rules offloaded to Vercel CDN redirects, with the opted out paths of each. */
  cdnRedirectPaths: Map<string, OptOut[]>;
}

export function createRouteContext(nitro: Nitro): RouteContext {
  const rules = sortRoutes(Object.keys(nitro.options.routeRules)).map(
    (path) => [path, nitro.options.routeRules[path]] as [string, NormalizedRouteRules]
  );

  // Route rule keys and handler routes are relative to the baseURL, as at runtime
  const routeSrc = (route: string) => routeToRegExp(joinURL(nitro.options.baseURL, route));

  const isStatic = nitro.options.static;

  // Determine which proxy rules can be offloaded to Vercel CDN rewrites,
  // and the `proxy: false` paths to keep out of each
  const proxyOptOuts = getOptOuts(rules, {
    rule: "proxy",
    baseURL: nitro.options.baseURL,
    routeSrc,
  });
  const cdnProxyPaths = new Map<string, OptOut[]>();
  for (const [path, routeRules] of rules) {
    if (!canUseVercelRewrite(routeRules.proxy)) {
      continue;
    }
    const optOutPaths = getOptOutPaths(path, proxyOptOuts, { isStatic });
    if (optOutPaths) {
      cdnProxyPaths.set(path, optOutPaths);
    }
  }

  const optOuts = getOptOuts(rules, {
    rule: "redirect",
    baseURL: nitro.options.baseURL,
    routeSrc,
  });

  // Determine which redirect rules can be offloaded to Vercel CDN redirects,
  // and the opted out paths to keep out of each
  const cdnRedirectPaths = new Map<string, OptOut[]>();
  for (const [path, routeRules] of rules) {
    if (
      !routeRules.redirect ||
      canUseVercelRewrite(routeRules.proxy) ||
      hasQueryWildcard(routeRules.redirect.to)
    ) {
      continue;
    }
    const optOutPaths = getOptOutPaths(path, optOuts, { isStatic });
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
function canUseVercelRewrite(proxy: NormalizedRouteRules["proxy"]): proxy is { to: string } {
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
function hasQueryWildcard(to: string): boolean {
  const index = to.search(/[?#]/);
  return index !== -1 && to.includes("**", index);
}

// --- header, redirect and proxy rules ---

/**
 * Headers of every rule, from the least to the most specific, without the paths that
 * reset them (`headers: false`). Those of CDN redirects and rewrites are not set on
 * their own route, which runs last and would override the headers of narrower rules.
 */
export function getHeaderRoutes({ rules, routeSrc }: RouteContext) {
  return rules
    .filter(([_, routeRules]) => hasHeaders(routeRules))
    .reverse()
    .flatMap(([key, routeRules]) => {
      const src = routeSrc(parseRouteKey(key).path);
      return getHeaderScopes(key, rules, routeSrc).map(({ methods, excluded }) => ({
        src: excludePaths(src, excluded),
        ...(methods && { methods }),
        headers: routeRules.headers,
        continue: true,
      }));
    });
}

type RedirectOrProxyRoute = {
  src: string;
  methods?: string[];
  dest?: string;
  status?: number;
  headers?: { Location: string };
};

/**
 * Redirect and proxy rules, from the most to the least specific: CDN rewrites
 * and redirects, and a route without `dest` for those left to the server function.
 */
export function getRedirectAndProxyRoutes(ctx: RouteContext): RedirectOrProxyRoute[] {
  const { rules, routeSrc, cdnProxyPaths, cdnRedirectPaths } = ctx;
  return rules.flatMap(([path, routeRules]) => {
    const { path: pattern, methods } = parseRouteKey(path);
    const src = routeSrc(pattern);
    const proxyOptOutPaths = cdnProxyPaths.get(path);
    if (proxyOptOutPaths) {
      const { to } = routeRules.proxy as ProxyRuleOptions;
      const target = resolveCatchAllTarget(to, { route: pattern, src });
      return [
        {
          src: excludePaths(
            target.src,
            proxyOptOutPaths.map((optOut) => optOut.src)
          ),
          ...(methods && { methods }),
          dest: target.to,
        },
      ];
    }
    const optOutPaths = cdnRedirectPaths.get(path);
    if (optOutPaths) {
      const redirect = routeRules.redirect as RedirectRuleOptions;
      const target = resolveCatchAllTarget(redirect.to, { route: pattern, src });
      return [
        {
          src: excludePaths(
            target.src,
            optOutPaths.map((optOut) => optOut.src)
          ),
          ...(methods && { methods }),
          status: redirect.status,
          headers: {
            Location: target.to,
          },
        },
      ];
    }
    return routeRules.redirect || routeRules.proxy
      ? [{ src: src.source, ...(methods && { methods }) }]
      : [];
  });
}

// --- public assets ---

// `Cache-Control: max-age` for a non-fallthrough public asset directory that
// does not set its own `maxAge`. Such assets are assumed to be immutable, since
// a missing one 404s rather than reaching the server. Opt out with `maxAge: 0`,
// or set a custom header with a `cache-control` route rule for the base.
const DEFAULT_PUBLIC_ASSET_MAX_AGE = 31_536_000; // 1 year

export type PublicAssetRoute = { src: string; cacheControl?: string };

/**
 * Routes matching every public asset directory that Vercel serves from the
 * filesystem instead of falling through to the server function.
 *
 * The root base is excluded to mirror the runtime, which never treats `/` as a
 * public asset base (see `isPublicAssetBaseURL`): a `/(.*)` source would otherwise
 * cache-control every response and, worse, 404 every dynamic route.
 *
 * Sources are joined with a slash (`/build/(.*)`, not `/build(.*)`) so a
 * sibling path such as `/buildings` is not matched, and escaped so that a base
 * containing regular expression characters stays literal.
 *
 * `cacheControl` is unset when a route rule already sets the header for the
 * base (or resets it with `headers: false`), which is the case for any directory
 * with a positive `maxAge` (see `resolveAssetsOptions`). Emitting it again would
 * duplicate the rule that is generated from route rules earlier in the routes
 * array, and setting it here would have no effect anyway: the first match wins.
 *
 * It is also unset for an explicit `maxAge: 0`, which opts the directory out of
 * the one-year default. Only a directory that never set a `maxAge` gets it.
 */
export function getPublicAssetRoutes(
  publicAssets: PublicAssetDir[],
  opts: { baseURL: string; routeRules: Record<string, NormalizedRouteRules> }
): PublicAssetRoute[] {
  const routes: PublicAssetRoute[] = [];
  for (const asset of publicAssets) {
    if (!isPrefixedPublicAssetDir(asset)) {
      continue;
    }
    const assetBase = asset.baseURL;
    const maxAge = asset.maxAge ?? DEFAULT_PUBLIC_ASSET_MAX_AGE;
    routes.push({
      src: joinURL(escapeRegExp(joinURL(opts.baseURL, assetBase)), "(.*)"),
      cacheControl:
        maxAge > 0 && !hasCacheControl(opts.routeRules[`${assetBase}/**`])
          ? `public, max-age=${maxAge}, immutable`
          : undefined,
    });
  }
  return routes;
}

export function getPublicAssetCorsRoutes(nitro: Nitro) {
  return getPublicAssetCorsHeaders(nitro).map(({ base, headers }) => ({
    src: joinURL(escapeRegExp(joinURL(nitro.options.baseURL, base)), "(.*)"),
    headers,
    continue: true,
  }));
}

export function getPublicAssetCacheRoutes(publicAssetRoutes: PublicAssetRoute[]) {
  return publicAssetRoutes
    .filter((route) => route.cacheControl)
    .map(({ src, cacheControl }) => ({
      src,
      headers: {
        "cache-control": cacheControl!,
      },
      continue: true,
    }));
}

export function getPublicAsset404Routes(publicAssetRoutes: PublicAssetRoute[]) {
  return publicAssetRoutes.map(({ src }) => ({
    src,
    status: 404,
    headers: {
      "cache-control": "no-store",
    },
    continue: false,
  }));
}

function hasCacheControl(routeRules: NormalizedRouteRules | undefined): boolean {
  return (
    routeRules?.headers === false ||
    Object.keys(routeRules?.headers || {}).some(
      (header) => header.toLowerCase() === "cache-control"
    )
  );
}

// --- functions ---

export function getISRRoutes(nitro: Nitro, ctx: RouteContext) {
  const { rules, routeSrc } = ctx;
  const isTriggered = createTriggeredRouteMatcher(nitro);
  return rules
    .filter(([key, value]) => value.isr !== undefined && !(value.isr && isTriggered(key)))
    .map(([key, value]) => {
      const src = `^(?<${ISR_URL_PARAM}>${routeSrc(key).source.slice(1, -1)})$`;
      if (value.isr === false) {
        // We need to write a rule to avoid route being shadowed by another cache rule elsewhere
        return {
          src,
          dest: FALLBACK_ROUTE,
        };
      }
      return {
        src,
        dest: withLeadingSlash(
          normalizeRouteDest(key) + ISR_SUFFIX + `?${ISR_URL_PARAM}=$${ISR_URL_PARAM}`
        ),
      };
    });
}

export function getFunctionRuleRoutes(nitro: Nitro, ctx: RouteContext) {
  const functionRules = getFunctionRules(nitro);
  const isTriggered = createTriggeredRouteMatcher(nitro);
  return functionRules
    ? sortRoutes(Object.keys(functionRules).filter((pattern) => !isTriggered(pattern))).map(
        (pattern) => ({
          src: ctx.routeSrc(pattern).source,
          dest: withLeadingSlash(normalizeRouteDest(pattern)),
        })
      )
    : [];
}

export function getObservabilityFunctionRoutes(
  nitro: Nitro,
  o11Routes: ObservabilityRoute[] | undefined,
  ctx: RouteContext
) {
  const isTriggered = createTriggeredRouteMatcher(nitro);
  return (o11Routes || [])
    .filter((route) => !isTriggered(route.route))
    .map((route) => ({
      src: ctx.routeSrc(route.route).source,
      dest: withLeadingSlash(route.dest),
    }));
}

export function getFallbackRoutes(
  nitro: Nitro,
  ctx: RouteContext,
  opts: { staticNotFound: boolean }
) {
  // If we are using an ISR function as a fallback
  // then we do not need to output the below fallback route as well
  if (nitro.options.routeRules["/**"]?.isr) {
    return [];
  }
  if (!opts.staticNotFound) {
    return [{ src: "/(.*)", dest: FALLBACK_ROUTE }];
  }
  return [
    // Only the fallback function serves these, so they have to come before the static 404
    ...getRedirectAndProxyRoutes(ctx)
      .filter((route) => !route.dest && !route.status)
      .map((route) => ({ ...route, dest: FALLBACK_ROUTE })),
    ...Object.keys(nitro.options.routes).map((route) => ({
      src: ctx.routeSrc(route).source,
      dest: FALLBACK_ROUTE,
    })),
    {
      src: "/(.*)",
      status: 404,
      dest: joinURL(nitro.options.baseURL, "404.html"),
    },
  ];
}

/**
 * Whether unmatched requests are served the static `404.html` (`vercel.staticNotFound`)
 * instead of the fallback function.
 */
export function hasStaticNotFound(nitro: Nitro): boolean {
  const { vercel, routeRules, serverEntry, output } = nitro.options;
  if (!vercel?.staticNotFound || nitro.options.static || routeRules["/**"]?.isr) {
    return false;
  }
  const reason =
    serverEntry && serverEntry.handler
      ? "the server entry handles all unmatched requests"
      : !existsSync(join(output.publicDir, "404.html")) &&
        "there is no `404.html` in the public output (prerender `/404.html` or add it to the public directory)";
  if (reason) {
    nitro.logger.warn(`[vercel] Ignoring \`staticNotFound\`, as ${reason}.`);
    return false;
  }
  return true;
}
