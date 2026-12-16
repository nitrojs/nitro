import type { AccessRequest, TrustOptions } from "./_trust.ts";
import { isIP } from "node:net";
import { isTrustedHost, parseHostname } from "./_trust.ts";

// Internal routes: local only, whatever the options. Listed exceptions are app-like routes.
export const INTERNAL_RE = /^\/_(?:nitro|vfs)(?:[/.;]|$)/i;
export const INTERNAL_EXCEPTIONS = new Set(["/_nitro/dev/reload"]);
export const TASK_RUN_RE = /^\/_nitro\/tasks\/./i;

/** Whether a path (without `baseURL`) is an internal route, which only the local machine may reach. */
export function isInternalPath(path: string): boolean {
  return INTERNAL_RE.test(path) && !INTERNAL_EXCEPTIONS.has(path);
}

/** Requests a browser shows as a page: navigations, else `GET` requests accepting HTML. */
export function isPageRequest(ctx: AccessRequest): boolean {
  const mode = ctx.header("sec-fetch-mode");
  if (mode) {
    return mode === "navigate";
  }
  return ctx.method === "GET" && /\btext\/html\b/.test(ctx.header("accept") || "");
}

/** An IP approval applies to requests for an IP address or a trusted host, from no other page. */
export function ipApprovalApplies(ctx: AccessRequest, opts: TrustOptions): boolean {
  const hostname = parseHostname(ctx.host);
  if (!hostname || !(isIP(hostname) || isTrustedHost(hostname, opts.trustedHosts))) {
    return false;
  }
  const origin = ctx.header("origin");
  if (origin === undefined) {
    return true;
  }
  if (opts.trustedOrigins?.some((o) => o.toLowerCase() === origin.toLowerCase())) {
    return true;
  }
  return URL.canParse(origin) && parseHostname(new URL(origin).host) === hostname;
}

/**
 * Path to match internal routes on, without `baseURL`. Every spelling a server could route the
 * same way (encoded, repeated slashes, dot segments) is checked, and an internal one wins.
 */
export function normalizePath(url: string, baseURL = "/"): string {
  // Origin-form (`/path?query`) as received, or absolute-form (`http://host/path`)
  const target = url.startsWith("/") ? url : URL.canParse(url) ? new URL(url).pathname : "/";
  const pathname = target.replace(/[?#].*$/s, "");
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {}
  const resolved = new URL(decoded.replace(/^\/+/, "/"), "http://localhost").pathname;
  const base = baseURL.replace(/\/+$/, "");
  const candidates = [pathname, decoded, resolved].flatMap((path) => {
    path = path.replace(/\/{2,}/g, "/");
    return base && (path === base || path.startsWith(`${base}/`))
      ? [path.slice(base.length) || "/", path]
      : [path];
  });
  return candidates.find((path) => INTERNAL_RE.test(path)) ?? candidates[0]!;
}
