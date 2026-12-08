import type { ViteDevServer } from "vite";
import { withoutBase } from "ufo";

/**
 * Whether the Vite dev server handles `url` itself: a Vite path (`/@vite/`, `/@fs/`, `/@id/`) or a
 * middleware mounted on a route.
 */
export function isViteRoute(server: ViteDevServer, url: string): boolean {
  return (
    /^\/@(?:vite|fs|id)\//.test(withoutBase(url, server.config.base || "/")) ||
    server.middlewares.stack.some((mw) => matchesMiddlewareRoute(mw.route, url))
  );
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
