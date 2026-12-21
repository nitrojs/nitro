import { isLoopbackIP, normalizeIP } from "./_ip.ts";

/** What the access rules read from a request, whatever the server it arrived on. */
export interface AccessRequest {
  /** Address of the connected peer (`"unix"` for a unix socket), `undefined` when unknown. */
  peer?: string;
  /** `Host` header (`:authority` on HTTP/2). */
  host?: string;
  /** Value of a request header (lower case name), several values joined with `, `. */
  header: (name: string) => string | undefined;
  method: string;
  /** Path and query, as received. */
  url: string;
  /** WebSocket upgrade request. */
  upgrade: boolean;
}

export interface TrustOptions {
  /** Host names served to the local machine only, besides `localhost` and loopback addresses. */
  trustedHosts?: string[];
  /** Origins allowed to send cross-site requests. */
  trustedOrigins?: string[];
}

/** Headers that proxies use to pass the address of the client they forward a request from. */
const FORWARDED_FOR_HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
  "x-client-ip",
  "x-cluster-client-ip",
  "fastly-client-ip",
  "fly-client-ip",
  "x-original-forwarded-for",
  "x-envoy-external-address",
  "x-appengine-user-ip",
];

/**
 * Whether a request comes from the local machine, read per request:
 *
 * 1. The peer is a loopback address (or a unix socket).
 * 2. `Host` is `localhost`, a `*.localhost` name, a loopback address or a trusted host.
 * 3. Proxy headers name no client other than a loopback one, and no other host.
 * 4. WebSocket upgrades come from no page (no `Origin`) or a page of such a host.
 *
 * Headers can only lower trust, never raise it.
 */
export function isLocalRequest(req: AccessRequest, opts: TrustOptions = {}): boolean {
  if (req.peer !== "unix" && !isLoopbackIP(req.peer)) {
    return false;
  }
  if (!isLocalHost(req.host, opts.trustedHosts)) {
    return false;
  }
  for (const name of FORWARDED_FOR_HEADERS) {
    const value = req.header(name);
    if (value !== undefined && !value.split(",").every((item) => isLoopbackAddress(item))) {
      return false;
    }
  }
  const forwardedHost = req.header("x-forwarded-host");
  if (
    forwardedHost !== undefined &&
    !forwardedHost.split(",").every((host) => isLocalHost(host, opts.trustedHosts))
  ) {
    return false;
  }
  const forwarded = req.header("forwarded");
  if (forwarded !== undefined && !isLocalForwarded(forwarded, opts)) {
    return false;
  }
  if (req.upgrade) {
    const origin = req.header("origin");
    if (origin !== undefined && !isLocalHost(originHost(origin), opts.trustedHosts)) {
      return false;
    }
  }
  return true;
}

/** Whether a `Host` value (with or without port) names the local machine or a trusted host. */
export function isLocalHost(host: string | undefined, trustedHosts: string[] = []): boolean {
  const hostname = parseHostname(host);
  if (!hostname) {
    return false;
  }
  if (hostname === "localhost" || hostname.endsWith(".localhost") || isLoopbackIP(hostname)) {
    return true;
  }
  return isTrustedHost(hostname, trustedHosts);
}

/** Whether a host name is listed (`myapp.test`), or under a listed domain (`.myapp.test`). */
export function isTrustedHost(hostname: string, trustedHosts: string[] = []): boolean {
  return trustedHosts.some((entry) => {
    const trusted = entry.toLowerCase().replace(/\.$/, "");
    return trusted.startsWith(".")
      ? hostname === trusted.slice(1) || hostname.endsWith(trusted)
      : hostname === trusted;
  });
}

/**
 * Whether a browser sends the request on behalf of another site: `Sec-Fetch-Site: cross-site`, or
 * an `Origin` of another host. Pages on other ports of the same host (`localhost:5173`) are the same
 * site. Origins listed in `trustedOrigins` never are.
 */
export function isCrossSiteRequest(req: AccessRequest, opts: TrustOptions = {}): boolean {
  const origin = req.header("origin");
  if (origin && isTrustedOrigin(origin, opts.trustedOrigins)) {
    return false;
  }
  const site = req.header("sec-fetch-site");
  if (site === "cross-site") {
    return true;
  }
  if (origin === undefined || site === "same-origin" || site === "same-site" || site === "none") {
    return false;
  }
  const from = originHost(origin);
  const to = parseHostname(req.host);
  if (!from || !to) {
    return true;
  }
  return from !== to && !(isLocalHost(from) && isLocalHost(to));
}

/** Whether an `Origin` is listed in `trustedOrigins` (case and trailing slashes ignored). */
export function isTrustedOrigin(origin: string, trustedOrigins: string[] = []): boolean {
  const normalize = (value: string) => value.toLowerCase().replace(/\/+$/, "");
  return trustedOrigins.some((trusted) => normalize(trusted) === normalize(origin));
}

/** Whether the request is a page navigation (a link, a form, a redirect, the address bar). */
export function isNavigationRequest(req: AccessRequest): boolean {
  return !req.upgrade && req.header("sec-fetch-mode") === "navigate";
}

/** Host name of a `Host` value, lower case, without port, brackets or trailing dot. */
export function parseHostname(host: string | undefined): string | undefined {
  const match = /^(?:\[([\w.:%~-]+)\]|([\w.%~-]+))(?::\d*)?$/.exec(host?.toLowerCase() || "");
  if (match?.[1]) {
    return normalizeIP(match[1]);
  }
  const hostname = match?.[2];
  return hostname && (normalizeIP(hostname) ?? (hostname.replace(/\.$/, "") || undefined));
}

function originHost(origin: string): string | undefined {
  if (!URL.canParse(origin)) {
    return;
  }
  return parseHostname(new URL(origin).host);
}

/** A forwarded client address: `127.0.0.1`, `127.0.0.1:1234`, `[::1]:1234`, `"[::1]"`. */
function isLoopbackAddress(value: string): boolean {
  let address = value.trim().replace(/^"(.*)"$/, "$1");
  if (address.startsWith("[")) {
    address = address.slice(1, address.indexOf("]"));
  } else if (/^[\d.]+:\d+$/.test(address)) {
    address = address.slice(0, address.lastIndexOf(":"));
  }
  return isLoopbackIP(address);
}

/** RFC 7239 `Forwarded`: every `for` must be a loopback address and every `host` a local one. */
function isLocalForwarded(value: string, opts: TrustOptions): boolean {
  for (const element of value.split(",")) {
    let client = false;
    for (const pair of element.split(";")) {
      const [key = "", ...rest] = pair.split("=");
      const param = key.trim().toLowerCase();
      const paramValue = rest
        .join("=")
        .trim()
        .replace(/^"(.*)"$/, "$1");
      if (param === "for") {
        if (!isLoopbackAddress(paramValue)) {
          return false;
        }
        client = true;
      }
      if (param === "host" && !isLocalHost(paramValue, opts.trustedHosts)) {
        return false;
      }
    }
    if (!client) {
      return false;
    }
  }
  return true;
}
