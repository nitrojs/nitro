/**
 * EdgeOne Pages Build Output API v3 config generator.
 *
 * Writes `.edgeone/cloud-functions/ssr-node/config.json` describing how the
 * platform should route incoming requests between static assets (served from
 * `.edgeone/assets/`) and the SSR function (`handler.js`).
 *
 * Spec: https://pages.edgeone.ai/document/building-output-configuration
 */
import type { Nitro, NormalizedRouteRules, RedirectRuleOptions } from "nitro/types";
import { join } from "pathe";
import { compareRoutes, routeToRegExp } from "rou3";
import { joinURL } from "ufo";
import { writeFile } from "../../utils/fs.ts";
import { getPublicAssetCorsHeaders } from "../_utils/cors.ts";
import { getOptOutPaths, getOptOuts } from "../_utils/redirects.ts";
import {
  REGEX_GROUP_RE,
  findShadowedRoute,
  hasHeaders,
  parseRouteKey,
  resolveCatchAllTarget,
  sortRoutes,
} from "../_utils/routes.ts";

const LOOKAROUND_RE = /(?<!\\)\(\?<?[=!]/;

type SourceRoute = {
  src: string;
  dest?: string;
  headers?: Record<string, string>;
  methods?: string[];
  continue?: boolean;
  status?: number;
};

type HandlerRoute = {
  handle: "filesystem";
};

type Route = SourceRoute | HandlerRoute;

interface EdgeOneConfig {
  version: 3;
  routes: Route[];
}

export async function writeEdgeOneConfig(nitro: Nitro) {
  nitro.routing.sync();

  const baseURL = nitro.options.baseURL || "/";

  const config: EdgeOneConfig = {
    version: 3,
    routes: [],
  };

  // Phase 1 — rules evaluated before the filesystem handler (headers, redirects).
  const rules = sortRoutes(Object.keys(nitro.options.routeRules || {})).map(
    (key) => [key, nitro.options.routeRules[key]] as [string, NormalizedRouteRules]
  );
  const routeSrc = (route: string) => routeToRegExp(joinURL(baseURL, route));
  const edgeRedirects = getEdgeRedirects(rules, { baseURL, routeSrc });

  config.routes.push(
    // Header-only rules, and the headers of redirects left to the server function
    // (least specific first, so more specific headers override on `continue`)
    ...rules
      .filter(([key, routeRules]) => hasHeaders(routeRules) && !edgeRedirects.has(key))
      .filter(([key]) => {
        const supported = isRE2(routeSrc(parseRouteKey(key).path));
        if (!supported) {
          nitro.logger.warn(
            `Skipping the headers of route rule \`${key}\` in the EdgeOne \`config.json\`, as RE2 cannot express the pattern. The Nitro runtime still applies them, but not to static assets.`
          );
        }
        return supported;
      })
      .reverse()
      .map(([key, routeRules]) => {
        const { path, methods } = parseRouteKey(key);
        return {
          src: toRE2(routeSrc(path)),
          ...(methods && { methods }),
          headers: routeRules.headers as Record<string, string>,
          continue: true,
        };
      }),
    // CORS headers of public asset dirs, which the server function does not serve
    ...getPublicAssetCorsHeaders(nitro).map(({ base, headers }) => ({
      src: toRE2(routeSrc(joinURL(base, "**"))),
      headers,
      continue: true,
    })),
    // Redirect rules (most specific first, as the first match stops routing)
    ...rules
      .filter(([key]) => edgeRedirects.has(key))
      .map(([key, routeRules]) => {
        const { path, methods } = parseRouteKey(key);
        const redirect = routeRules.redirect as RedirectRuleOptions;
        const target = resolveCatchAllTarget(redirect.to, { route: path, src: routeSrc(path) });
        return {
          src: toRE2(target.src),
          ...(methods && { methods }),
          status: redirect.status || 302,
          headers: {
            Location: target.to,
            ...(routeRules.headers as Record<string, string>),
          },
        };
      })
  );

  // The filesystem handler serves any matching file under `.edgeone/assets/`.
  // Requests that don't match a static file fall through to the rules below,
  // which forward dynamic paths to the SSR function.
  config.routes.push({ handle: "filesystem" });

  // Phase 2 — dynamic routes evaluated after the filesystem handler.
  const apiRoutes = nitro.routing.routes.routes
    .filter((route) => {
      const handler = Array.isArray(route.data) ? route.data[0] : route.data;
      return handler && !handler.middleware && route.route !== "/**";
    })
    .map((route) => ({
      path: route.route,
      method: route.method || "*",
    }));

  for (const route of apiRoutes) {
    const src = routeSrc(route.path);
    // The final catch-all forwards the requests of a pattern that RE2 cannot express
    if (!isRE2(src)) {
      continue;
    }
    const sourceRoute: SourceRoute = { src: toRE2(src) };
    if (route.method !== "*") {
      sourceRoute.methods = [route.method.toUpperCase()];
    }
    config.routes.push(sourceRoute);
  }

  // SSR page routes declared by the framework (e.g. Nuxt) plus any scanned handlers.
  const ssrRoutes = [
    ...new Set([
      ...(nitro.options.ssrRoutes || []),
      ...[...nitro.scannedHandlers, ...nitro.options.handlers]
        .filter((h) => !h.middleware && h.route && h.route !== "/**")
        .map((h) => h.route!),
    ]),
  ];

  for (const route of ssrRoutes) {
    const src = routeSrc(route);
    if (!isRE2(src) || apiRoutes.some((r) => compareRoutes(r.path, route) === "equal")) {
      continue;
    }
    config.routes.push({ src: toRE2(src) });
  }

  // Final catch-all forwards anything unmatched above to the SSR function.
  // Includes requests without the baseURL prefix so the runtime can redirect
  // or normalize them instead of returning a platform-level 404.
  config.routes.push({
    src: toRE2(routeSrc("/**")),
  });
  if (baseURL !== "/") {
    config.routes.push({
      src: "^/(.*)$",
    });
  }

  const configContent = JSON.stringify(config, null, 2);
  await writeFile(join(nitro.options.output.serverDir, "config.json"), configContent, nitro.logger);

  return {
    apiRoutes,
  };
}

/**
 * Keys of the redirect rules that `config.json` can apply like the runtime does.
 *
 * The others are left to the server function: redirects with paths opted out by
 * `redirect: false` or by their own target, which RE2 cannot keep out without a
 * lookahead, patterns that RE2 cannot express, and broader redirects that would
 * take precedence over one of these.
 */
function getEdgeRedirects(
  rules: [string, NormalizedRouteRules][],
  opts: { baseURL: string; routeSrc: (route: string) => RegExp }
): Set<string> {
  const optOuts = getOptOuts(rules, { rule: "redirect", ...opts });
  const redirects = new Set<string>();
  const skipped: string[] = [];
  for (const [key, routeRules] of rules) {
    if (!routeRules.redirect) {
      continue;
    }
    if (
      getOptOutPaths(key, optOuts)?.length === 0 &&
      isRE2(opts.routeSrc(parseRouteKey(key).path)) &&
      !findShadowedRoute(key, skipped)
    ) {
      redirects.add(key);
    } else {
      skipped.push(key);
    }
  }
  return redirects;
}

/** Whether RE2, which has no lookaheads or lookbehinds, can read a regex. */
function isRE2(src: RegExp): boolean {
  return !LOOKAROUND_RE.test(src.source);
}

/**
 * Source of a rou3 `routeToRegExp` regex with named groups made plain. EdgeOne
 * matches `routes[].src` with Go's RE2 engine, which only reads `(?<name>…)`
 * since Go 1.22. Group numbers, and so `$n` references, are unchanged.
 */
function toRE2(src: RegExp): string {
  return src.source.replace(REGEX_GROUP_RE, (token, name) => (name ? "(" : token));
}
