import { defu } from "defu";
import type { Nitro, NormalizedRouteRules } from "nitro/types";
import { sortRoutes } from "../_utils/routes.ts";
import { SCHEDULE_HANDLER_ROUTE, getVercelScheduleFunction } from "./schedules.ts";
import {
  SURROUNDING_SLASH_RE,
  createPatternRouter,
  matchPattern,
  normalizeRouteDest,
} from "./_utils.ts";

export type ObservabilityRoute = {
  route: string; // route pattern
  dest: string; // function name
};

export function getObservabilityRoutes(nitro: Nitro): ObservabilityRoute[] {
  // Vercel resolves functions and static files from a single path to output
  // map that functions are added to last, so a function at the path of a
  // prerendered file hides that file and serves the route with SSR on every
  // request (#4242).
  const prerenderedPaths = new Set(
    (nitro._prerenderedRoutes || [])
      .filter((route) => route.fileName)
      .map((route) => route.route.replace(SURROUNDING_SLASH_RE, ""))
  );

  // ISR routes are served by their ISR function, so they need neither an
  // observability function nor a `config.json` route (#3563, #4447).
  const routeRulesRouter = createPatternRouter(nitro.options.routeRules);
  const hasISR = (route: string) =>
    (defu({}, ...matchPattern(routeRulesRouter, route).reverse()) as NormalizedRouteRules).isr;

  const routePatterns = [
    ...new Set([
      ...(nitro.options.ssrRoutes || []),
      ...[...nitro.scannedHandlers, ...nitro.options.handlers]
        .filter((h) => !h.middleware && h.route)
        .map((h) => h.route!),
    ]),
  ].filter(
    (route) =>
      !prerenderedPaths.has(route.replace(SURROUNDING_SLASH_RE, "")) &&
      !hasISR(route) &&
      !isPrivateScheduleRoute(nitro, route)
  );

  return sortRoutes(routePatterns).map((route) => ({
    route,
    dest: normalizeRouteDest(route),
  }));
}

function isPrivateScheduleRoute(nitro: Nitro, route: string) {
  return route === SCHEDULE_HANDLER_ROUTE && !!getVercelScheduleFunction(nitro);
}
