import { defu } from "defu";
import type { Nitro } from "nitro/types";
import type { VercelBuildConfigV3 } from "./types.ts";
import type { ObservabilityRoute } from "./observability.ts";
import { getPrerenderOverrides } from "./overrides.ts";
import { getVercelBuildOutputSchedules, getVercelSchedulesMode } from "./schedules.ts";
import { createRouteContext } from "./routes/context.ts";
import { getHeaderRoutes, getRedirectAndProxyRoutes } from "./routes/rules.ts";
import {
  getPublicAsset404Routes,
  getPublicAssetCacheRoutes,
  getPublicAssetCorsRoutes,
  getPublicAssetRoutes,
} from "./routes/public-assets.ts";
import {
  getFallbackRoutes,
  getFunctionRuleRoutes,
  getISRRoutes,
  getObservabilityFunctionRoutes,
} from "./routes/functions.ts";

// https://vercel.com/docs/build-output-api/configuration

export function generateBuildConfig(nitro: Nitro, o11Routes?: ObservabilityRoute[]) {
  const ctx = createRouteContext(nitro);

  const publicAssetRoutes = getPublicAssetRoutes(nitro.options.publicAssets, {
    baseURL: nitro.options.baseURL,
    routeRules: nitro.options.routeRules,
  });

  const config = defu(nitro.options.vercel?.config, {
    version: 3,
    framework: {
      name: nitro.options.framework.name,
      version: nitro.options.framework.version,
    },
    overrides: getPrerenderOverrides(nitro._prerenderedRoutes),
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
    // Observability routes
    ...getObservabilityFunctionRoutes(o11Routes, ctx),
    ...getFallbackRoutes(nitro)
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
