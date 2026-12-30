import fsp from "node:fs/promises";
import { constants } from "node:fs";
import { defu } from "defu";
import type { Nitro, NormalizedRouteRules } from "nitro/types";
import { basename, dirname, relative, resolve } from "pathe";
import {
  addRoute,
  compareRoutes,
  createRouter,
  findOverlappingRoutes,
  type RouterContext,
} from "rou3";
import { writeFile } from "../_utils/fs.ts";
import { sortRoutes } from "../_utils/routes.ts";
import type { PrerenderFunctionConfig, VercelServerlessFunctionConfig } from "./types.ts";
import type { FileExcluder } from "./exclude-files.ts";
import { ISR_URL_PARAM } from "./runtime/isr.ts";
import { SCHEDULE_HANDLER_ROUTE, getVercelScheduleFunction } from "./schedules.ts";

// --- function directories ---

/**
 * `vercel.functionRules`, without the rule for the private scheduled tasks function, which is
 * written separately and must not get a public route.
 */
export function getFunctionRules(nitro: Nitro) {
  const functionRules = nitro.options.vercel?.functionRules;
  if (!functionRules) {
    return functionRules;
  }
  const scheduleRoute = getVercelScheduleFunction(nitro) && SCHEDULE_HANDLER_ROUTE;
  return Object.fromEntries(
    Object.entries(functionRules)
      .filter(([route]) => route !== scheduleRoute)
      .map(([route, rule]) => [
        route,
        hasTriggers(rule)
          ? { ...rule, environment: { ...rule.environment, [TRIGGER_FUNCTION_ENV]: "1" } }
          : rule,
      ])
  );
}

/**
 * Set only in the environment of triggered functions (`vercel.functionRules` entries with
 * `experimentalTriggers` or `triggers`, such as the Vercel Queues consumer).
 */
export const TRIGGER_FUNCTION_ENV = "NITRO_VERCEL_TRIGGER_FUNCTION";

/** Whether the function is invoked by the platform (`experimentalTriggers` or `triggers`). */
export function hasTriggers(config: VercelServerlessFunctionConfig | undefined): boolean {
  const { experimentalTriggers, triggers } = (config || {}) as Record<string, unknown[]>;
  return !!(experimentalTriggers?.length || triggers?.length);
}

/**
 * Matches the routes whose function is triggered: those that the most specific
 * `vercel.functionRules` entry they match gives triggers to. They get no public route.
 */
export function createTriggeredRouteMatcher(nitro: Nitro): (route: string) => boolean {
  const functionRules = getFunctionRules(nitro);
  if (!functionRules) {
    return () => false;
  }
  const router = createPatternRouter(functionRules);
  return (route) => hasTriggers(matchPattern(router, route).at(-1));
}

export async function createFunctionDirWithCustomConfig(
  funcDir: string,
  serverDir: string,
  baseFunctionConfig: VercelServerlessFunctionConfig,
  overrides: VercelServerlessFunctionConfig,
  functionPath: string,
  excluder: FileExcluder
) {
  await fsp.cp(serverDir, funcDir, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
    filter: (src) => basename(src) !== ".vc-config.json",
  });
  const mergedConfig = defu(overrides, baseFunctionConfig);
  for (const [key, value] of Object.entries(overrides)) {
    if (Array.isArray(value)) {
      (mergedConfig as Record<string, unknown>)[key] = value;
    }
  }

  // Auto-derive consumer for queue/v2beta triggers
  const triggers = mergedConfig.experimentalTriggers;
  if (Array.isArray(triggers)) {
    for (const trigger of triggers as Array<Record<string, unknown>>) {
      if (trigger.type === "queue/v2beta" && !trigger.consumer) {
        trigger.consumer = sanitizeConsumerName(functionPath);
      }
    }
  }

  const { excludeFiles, ...vcConfig } = mergedConfig;
  await excluder.exclude(funcDir, excludeFiles, {
    handler: vcConfig.handler as string | undefined,
  });

  await writeFile(resolve(funcDir, ".vc-config.json"), JSON.stringify(vcConfig, null, 2));
}

/** A function directory that shares the base function through a symlink. */
export async function linkFunctionDir(funcDir: string, serverDir: string) {
  await fsp.mkdir(dirname(funcDir), { recursive: true });
  await fsp.symlink("./" + relative(dirname(funcDir), serverDir), funcDir, "junction");
}

/**
 * Encodes a function path into a consumer name for queue/v2beta triggers.
 * Mirrors the encoding from @vercel/build-utils sanitizeConsumerName().
 * @see https://github.com/vercel/vercel/blob/main/packages/build-utils/src/lambda.ts
 */
export function sanitizeConsumerName(functionPath: string): string {
  let result = "";
  for (const char of functionPath) {
    if (char === "_") {
      result += "__";
    } else if (char === "/") {
      result += "_S";
    } else if (char === ".") {
      result += "_D";
    } else if (/[A-Za-z0-9-]/.test(char)) {
      result += char;
    } else {
      result += "_" + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return result;
}

// --- isr ---

export const ISR_SUFFIX = "-isr"; // Avoid using . as it can conflict with routing

export async function writePrerenderConfig(
  filename: string,
  isrConfig: NormalizedRouteRules["isr"],
  bypassToken?: string
) {
  const prerenderConfig = resolvePrerenderConfig(isrConfig, bypassToken);
  await writeFile(filename, JSON.stringify(prerenderConfig, null, 2));
}

/** The `.prerender-config.json` of the ISR function of a route rule with `isr`. */
export function resolvePrerenderConfig(
  isrConfig: NormalizedRouteRules["isr"],
  bypassToken?: string
): PrerenderFunctionConfig {
  // Normalize route rule
  if (typeof isrConfig === "number") {
    isrConfig = { expiration: isrConfig };
  } else if (isrConfig === true) {
    isrConfig = { expiration: false };
  } else {
    isrConfig = { ...isrConfig };
  }

  // Generate prerender config
  const prerenderConfig: PrerenderFunctionConfig = {
    expiration: isrConfig.expiration ?? false,
    bypassToken,
    ...isrConfig,
  };

  // Vercel only forwards the query string to the function with `passQuery`.
  // Without it, every `allowQuery` cache entry is rendered without its query
  // params (#4408). Decide on the user's list, before `__isr_route` is added.
  if (prerenderConfig.allowQuery?.length && prerenderConfig.passQuery === undefined) {
    prerenderConfig.passQuery = true;
  }

  if (prerenderConfig.allowQuery && !prerenderConfig.allowQuery.includes(ISR_URL_PARAM)) {
    prerenderConfig.allowQuery = [...prerenderConfig.allowQuery, ISR_URL_PARAM];
  }

  return prerenderConfig;
}

// --- observability ---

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

  const isTriggered = createTriggeredRouteMatcher(nitro);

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
      !(hasISR(route) && !isTriggered(route)) &&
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

// --- function names ---

export const FALLBACK_ROUTE = "/__server";

export const SURROUNDING_SLASH_RE = /^\/+|\/+$/g;

const SAFE_FS_CHAR_RE = /[^a-zA-Z0-9_.[\]/]/g;

// Output is a destination pathname to function name
export function normalizeRouteDest(route: string) {
  return (
    route
      .split("/")
      .slice(1)
      .map((segment) => {
        if (segment.startsWith("**")) {
          return `[...${segment.replace(/[*:]/g, "")}]`;
        }
        const catchAll = segment.match(/^:(\w+)\(\.\*\)$/);
        if (catchAll) {
          return `[...${catchAll[1]}]`;
        }
        if (segment === "*") {
          return "[...]";
        }
        if (segment.startsWith(":")) {
          return `[${segment.slice(1)}]`;
        }
        if (segment.includes(":")) {
          return `[${segment.replace(/:/g, "_")}]`;
        }
        return segment;
      })
      // Only use filesystem-safe characters
      .map((segment) => segment.replace(SAFE_FS_CHAR_RE, "-"))
      .join("/") || "index"
  );
}

// --- rou3 pattern utils ---

/**
 * A router looked up with route *patterns* (a `routeRules` key, a handler
 * route), not with request paths. See {@link matchPattern}.
 */
export function createPatternRouter<T>(entries: Record<string, T>) {
  const router = createRouter<{ route: string; data: T }>();
  for (const [route, data] of Object.entries(entries)) {
    addRoute(router, "", route, { route, data });
  }
  return router;
}

/**
 * Data of each registered pattern that matches every path `pattern` matches,
 * from the least to the most specific.
 */
export function matchPattern<T>(
  router: RouterContext<{ route: string; data: T }>,
  pattern: string
) {
  return findOverlappingRoutes(router, "", pattern)
    .filter(({ data }) => {
      const comparison = compareRoutes(data.route, pattern);
      return comparison === "equal" || comparison === "superset";
    })
    .map(({ data }) => data.data);
}
