import { existsSync } from "node:fs";
import { defu } from "defu";
import mime from "mime";
import { resolve } from "pathe";
import type { Nitro, PrerenderRoute } from "nitro/types";
import { withoutLeadingSlash } from "ufo";
import type { VercelBuildConfigV3 } from "./types.ts";
import { type ObservabilityRoute, SURROUNDING_SLASH_RE } from "./functions.ts";
import {
  createRouteContext,
  getFallbackRoutes,
  getFunctionRuleRoutes,
  getHeaderRoutes,
  getISRRoutes,
  getObservabilityFunctionRoutes,
  getPublicAsset404Routes,
  getPublicAssetCacheRoutes,
  getPublicAssetCorsRoutes,
  getPublicAssetRoutes,
  getRedirectAndProxyRoutes,
} from "./routes.ts";
import { getVercelBuildOutputSchedules, getVercelSchedulesMode } from "./schedules.ts";

// https://vercel.com/docs/build-output-api/configuration

export function generateBuildConfig(nitro: Nitro, o11Routes?: ObservabilityRoute[]) {
  const ctx = createRouteContext(nitro);

  const publicAssetRoutes = getPublicAssetRoutes(nitro.options.publicAssets, {
    baseURL: nitro.options.baseURL,
    routeRules: nitro.options.routeRules,
  });

  // Whether the static 404 route is actually installed. Only then is the root
  // 404.html kept under its own name for that route to serve: a static site
  // build returns before the route is emitted, and an ISR catch-all route takes
  // over the fallback.
  const useStatic404 =
    nitro.options.vercel?.staticNotFound &&
    !nitro.options.static &&
    !nitro.options.routeRules["/**"]?.isr &&
    existsSync(resolve(nitro.options.output.publicDir, "404.html"));

  const config = defu(nitro.options.vercel?.config, {
    version: 3,
    framework: {
      name: nitro.options.framework.name,
      version: nitro.options.framework.version,
    },
    overrides: getPrerenderOverrides(nitro._prerenderedRoutes, useStatic404),
    routes: [
      // Header-only rules, and the headers of CDN redirects for the paths they skip
      // (least specific first, so more specific headers override on `continue`)
      ...getHeaderRoutes(ctx),
      // CORS headers of public asset dirs, which the server function does not serve
      ...getPublicAssetCorsRoutes(nitro),
      // Redirect and proxy rules (most specific first)
      // Rules left to the server function stop routing so that less specific
      // rules below cannot match.
      // https://vercel.com/docs/rewrites
      ...getRedirectAndProxyRoutes(ctx),
      // Skew protection
      ...getSkewProtectionRoutes(nitro),
      // Public asset rules
      ...getPublicAssetCacheRoutes(publicAssetRoutes),
      { handle: "filesystem" },
      // Missing public assets must not fall through to the server function,
      // which would serve dynamic content under the immutable header above.
      // `no-store` keeps that header off this 404.
      ...getPublicAsset404Routes(publicAssetRoutes),
    ],
  } as VercelBuildConfigV3);

  addSchedules(nitro, config);

  // Early return if we are building a static site
  if (nitro.options.static) {
    return config;
  }

  config.routes!.push(
    // ISR rules
    ...getISRRoutes(ctx),
    // Route function config routes
    ...getFunctionRuleRoutes(nitro, ctx),
    // Observability routes, including any catch-all handler the app registers
    // explicitly. The SSR renderer is not one of them: it is reached through
    // the generated fallback route below, which the static 404 route replaces.
    ...getObservabilityFunctionRoutes(o11Routes, ctx),
    ...getFallbackRoutes(nitro, useStatic404)
  );

  return config;
}

function addSchedules(nitro: Nitro, config: VercelBuildConfigV3) {
  // Schedules from scheduledTasks
  if (getVercelSchedulesMode(nitro.options)) {
    if (!nitro.options.static) {
      const schedules = getVercelBuildOutputSchedules(nitro);
      if (Object.keys(schedules).length > 0) {
        config.schedules = { ...schedules, ...config.schedules };
      }
    } else if (Object.keys(nitro.options.scheduledTasks || {}).length > 0) {
      nitro.logger.warn(
        "Scheduled tasks are not supported by the `vercel-static` preset. Use the `vercel` preset to run them with Vercel Schedules."
      );
    }
  }
  // Cron jobs from scheduledTasks
  else if (
    nitro.options.experimental.tasks &&
    Object.keys(nitro.options.scheduledTasks || {}).length > 0
  ) {
    const cronPath = nitro.options.vercel!.cronHandlerRoute || "/_vercel/cron";
    const cronEntries = Object.keys(nitro.options.scheduledTasks).map((schedule) => ({
      path: cronPath,
      schedule,
    }));
    config.crons = [...cronEntries, ...(config.crons || [])];
  }
}

function getSkewProtectionRoutes(nitro: Nitro) {
  if (!nitro.options.vercel?.skewProtection || !nitro.options.manifest?.deploymentId) {
    return [];
  }
  return [
    {
      src: "/.*",
      has: [
        {
          type: "header",
          key: "Sec-Fetch-Dest",
          value: "document",
        },
      ],
      headers: {
        "Set-Cookie": `__vdpl=${nitro.options.manifest.deploymentId}; Path=${nitro.options.baseURL}; SameSite=Lax; Secure; HttpOnly`,
      },
      continue: true,
    },
  ];
}

// Vercel serves `<dir>/index.html` (and extensionless `<dir>/index`) at `<dir>`
// using built-in directory indexes.
const INDEX_FILE_RE = /(^|\/)index(\.html)?$/;

/**
 * Map prerendered files to the route and content type they should be served with.
 *
 * Paths are always slash-free: Vercel strips slashes when matching, so a path
 * that keeps a trailing slash matches nothing at all (#4392), and the root
 * route has to map to an empty path (ufo's slash helpers cannot produce one).
 *
 * Files that Vercel already serves at the route using its built-in directory
 * indexes keep their path, and only get an entry when their content type
 * cannot be inferred from the file name.
 *
 * When `preserve404` is true, the root `404.html` file is not re-keyed even if
 * the route is `/404`. This ensures the catch-all static 404 route can reference
 * the file by its original name.
 */
export function getPrerenderOverrides(
  prerenderedRoutes: PrerenderRoute[] = [],
  preserve404 = false
) {
  const overrides: Record<string, { path?: string; contentType?: string }> = {};

  for (const { route, fileName, contentType } of prerenderedRoutes) {
    if (!fileName) {
      continue;
    }
    const file = withoutLeadingSlash(fileName);
    const path = route.replace(SURROUNDING_SLASH_RE, "");
    const override: { path?: string; contentType?: string } = {};

    // Only re-key when Vercel does not already serve the file at `path`: it
    // serves `<dir>/index.*` at `<dir>` via its built-in directory index, and
    // re-keying a file onto its own path would delete it, since Vercel drops
    // the original entry.
    //
    // When preserve404 is true, skip re-keying for root 404.html so the
    // catch-all static 404 route can reference it by its original name.
    const isRoot404 = preserve404 && file === "404.html";
    if (!isRoot404 && file !== path && file.replace(INDEX_FILE_RE, "") !== path) {
      override.path = path;
    }

    // Vercel infers the content type from the file name, which has no
    // extension to go on for a non-HTML route ending in `/` (`/data/` is
    // prerendered to `data/index`) and would be served as a download.
    if (contentType && !mime.getType(file)) {
      override.contentType = contentType;
    }

    if (override.path !== undefined || override.contentType) {
      overrides[file] = override;
    }
  }

  return overrides;
}
