import type { ViteDevServer } from "vite";

/**
 * Whether a middleware mounted on a route of the Vite dev server handles `url`.
 */
export function isMountedMiddlewareRoute(server: ViteDevServer, url: string): boolean {
  return server.middlewares.stack.some((mw) => matchesMiddlewareRoute(mw.route, url));
}

/**
 * Whether a connect middleware mounted on `route` handles `url` (same matching as connect).
 */
export function matchesMiddlewareRoute(route: string | undefined, url: string): boolean {
  route = route?.replace(/\/$/, "").toLowerCase();
  if (!route) {
    return false;
  }
  const path = url.replace(/[?#].*$/, "").toLowerCase();
  if (!path.startsWith(route)) {
    return false;
  }
  const boundary = path[route.length];
  return !boundary || boundary === "/" || boundary === ".";
}
