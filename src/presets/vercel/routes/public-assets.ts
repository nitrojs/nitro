import type { Nitro, NormalizedRouteRules, PublicAssetDir } from "nitro/types";
import { joinURL } from "ufo";
import { escapeRegExp } from "../../../utils/regex.ts";
import { getPublicAssetCorsHeaders } from "../../_utils/cors.ts";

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
 * public asset base (see `publicAssetBases`): a `/(.*)` source would otherwise
 * cache-control every response and, worse, 404 every dynamic route.
 *
 * Sources are joined with a slash (`/build/(.*)`, not `/build(.*)`) so a
 * sibling path such as `/buildings` is not matched, and escaped so that a base
 * containing regular expression characters stays literal.
 *
 * `cacheControl` is unset when a route rule already sets the header for the
 * base, which is the case for any directory with a positive `maxAge` (see
 * `resolveAssetsOptions`). Emitting it again would duplicate the rule that is
 * generated from route rules earlier in the routes array, and setting it here
 * would have no effect anyway: the first match wins.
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
    const assetBase = asset.baseURL || "/";
    if (asset.fallthrough || assetBase === "/") {
      continue;
    }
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
  return Object.keys(routeRules?.headers || {}).some(
    (header) => header.toLowerCase() === "cache-control"
  );
}
