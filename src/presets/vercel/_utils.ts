import {
  addRoute,
  compareRoutes,
  createRouter,
  findOverlappingRoutes,
  type RouterContext,
} from "rou3";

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
