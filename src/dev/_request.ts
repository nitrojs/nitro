import { getRequestIP, type H3Event } from "h3";

/**
 * Whether a request to the dev server originates from the loopback interface.
 *
 * Used to gate dev-only debug endpoints (the VFS viewer and the task runner) so
 * they are not reachable from other hosts when the dev server is bound to a
 * non-loopback address, which is the default (`devServer.hostname` is unset).
 *
 * Requests relayed by a proxy or tunnel on the same host, and requests for a
 * non-loopback host name, are not local either.
 */
export function isLocalDevRequest(event: H3Event): boolean {
  const { socket } = event.runtime?.node?.req || {};

  // prettier-ignore
  const isUnixSocket =
    // No network addresses
    (!socket?.remoteAddress && !socket?.localAddress) &&
    // Empty address object
    Object.keys(socket?.address?.() || {}).length === 0 &&
    // Socket is readable/writable but has no port info
    socket?.readable && socket?.writable && !socket?.remotePort;

  if (!isUnixSocket && forwardedHeaders.some((name) => event.req.headers.has(name))) {
    return false;
  }

  if (!isLoopbackHost(new URL(event.req.url).hostname)) {
    return false;
  }

  const ip = getRequestIP(event, { xForwardedFor: isUnixSocket });
  const v4 = ip?.toLowerCase().startsWith("::ffff:") ? ip.slice(7) : ip;

  return Boolean(v4 && loopbackIPRE.test(v4));
}

const loopbackIPRE = /^(?:::1|127\.\d+\.\d+\.\d+)$/;

const forwardedHeaders = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-real-ip",
  "cf-connecting-ip",
];

// Also the unspecified addresses, which dev server URLs show when listening on all interfaces
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::" ||
    host === "0.0.0.0" ||
    loopbackIPRE.test(host)
  );
}
