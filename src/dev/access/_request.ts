import type { IncomingMessage } from "node:http";
import type { Http2ServerRequest } from "node:http2";
import type { ServerRequest } from "srvx";
import type { AccessRequest } from "./_trust.ts";
import { NodeRequest } from "srvx/node";
import { normalizeIP } from "./_ip.ts";

/** Header carrying a device token (`nitro approve --token`) or the token of `nitro fetch`. */
export const TOKEN_HEADER = "x-nitro-dev-token";

export type NodeIncomingRequest = IncomingMessage | Http2ServerRequest;

/** A request as seen by the access guard, with the means to remove its access credentials. */
export interface AccessContext extends AccessRequest {
  /** Values of the session cookie and the token header, if any. */
  credentials: (cookieName: string) => { sessions: string[]; token?: string };
  /** Remove the session cookie and the token header, so that the app never sees them. */
  strip: (cookieName: string) => void;
  /** The request as a srvx `ServerRequest`, with the peer address as `ip` (for `authorize`). */
  request: () => ServerRequest;
  /** HTTPS request. */
  secure: boolean;
  /** Objects standing for the request in Nitro handlers (`event.req`, `event.runtime.node.req`). */
  targets: () => object[];
}

/** Access context of a Node.js request (HTTP/1 or HTTP/2 compatibility API). */
export function nodeAccessContext(
  req: NodeIncomingRequest,
  request?: ServerRequest
): AccessContext {
  const peer = nodePeer(req.socket);
  const headers = req.headers as Record<string, string | string[] | undefined>;
  const header = (name: string) => {
    const value = headers[name];
    return Array.isArray(value) ? value.join(", ") : value;
  };
  return {
    peer,
    host: requestHost(header(":authority"), header("host")),
    header,
    method: req.method || "GET",
    url: req.url || "/",
    upgrade: isUpgrade(header("upgrade")),
    secure: !!(req.socket as { encrypted?: boolean } | undefined)?.encrypted,
    credentials: (cookieName) => ({
      sessions: readCookies(header("cookie"), cookieName),
      token: header(TOKEN_HEADER),
    }),
    strip: (cookieName) => {
      stripNodeHeaders(req, cookieName);
      if (request) {
        stripWebHeaders(request, cookieName);
      }
    },
    request: () => withPeerIP(request ?? new NodeRequest({ req: req as IncomingMessage }), peer),
    targets: () => (request ? [req, request] : [req]),
  };
}

/** Access context of a request received by a srvx server (Node.js, Bun or Deno). */
export function serverAccessContext(req: ServerRequest): AccessContext {
  const nodeReq = req.runtime?.node?.req;
  if (nodeReq) {
    return nodeAccessContext(nodeReq, req);
  }
  const header = (name: string) => req.headers.get(name) ?? undefined;
  const peer = webPeer(req);
  return {
    peer,
    // The URL is built from `Host` by the server (or given by the code passing the request in)
    host: header("host") ?? URL.parse(req.url)?.host,
    header,
    method: req.method,
    url: req.url.slice(req.url.indexOf("/", req.url.indexOf("//") + 2)),
    upgrade: isUpgrade(header("upgrade")),
    secure: req.url.startsWith("https:"),
    credentials: (cookieName) => ({
      sessions: readCookies(header("cookie"), cookieName),
      token: header(TOKEN_HEADER),
    }),
    strip: (cookieName) => stripWebHeaders(req, cookieName),
    request: () => withPeerIP(req, peer),
    targets: () => [req],
  };
}

function nodePeer(socket: NodeIncomingRequest["socket"] | undefined): string | undefined {
  if (!socket) {
    return;
  }
  if (socket.remoteAddress) {
    return socket.remoteAddress;
  }
  const server = (socket as { server?: { address?: () => unknown } }).server;
  return typeof server?.address?.() === "string" ? "unix" : undefined;
}

function webPeer(req: ServerRequest): string | undefined {
  const bun = req.runtime?.bun;
  if (bun) {
    return bun.server.requestIP(req as Request)?.address;
  }
  const remoteAddr = req.runtime?.deno?.info?.remoteAddr as
    | { transport?: string; hostname?: string }
    | undefined;
  if (remoteAddr) {
    return remoteAddr.transport === "unix" ? "unix" : remoteAddr.hostname;
  }
  // Requests passed in by the code of the process (`req.ip` set by the caller)
  return req.ip;
}

/** `Host`, or `:authority` on HTTP/2. Both, when they differ, name no host. */
function requestHost(authority: string | undefined, host: string | undefined) {
  if (authority && host && authority.toLowerCase() !== host.toLowerCase()) {
    return;
  }
  return authority || host;
}

function isUpgrade(value: string | undefined) {
  return value?.toLowerCase() === "websocket";
}

function readCookies(cookie: string | undefined, name: string): string[] {
  const values: string[] = [];
  for (const part of cookie?.split(";") || []) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) {
      values.push(part.slice(index + 1).trim());
    }
  }
  return values;
}

function withoutCookie(cookie: string, name: string): string {
  return cookie
    .split(";")
    .filter((part) => part.slice(0, part.indexOf("=")).trim() !== name)
    .join(";")
    .trim();
}

function stripNodeHeaders(req: NodeIncomingRequest, cookieName: string) {
  const headers = req.headers as Record<string, string | string[] | undefined>;
  delete headers[TOKEN_HEADER];
  const cookie = headers.cookie;
  if (typeof cookie === "string") {
    const value = withoutCookie(cookie, cookieName);
    if (value) {
      headers.cookie = value;
    } else {
      delete headers.cookie;
    }
  }
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    const name = raw[i]!.toLowerCase();
    if (name === TOKEN_HEADER) {
      raw.splice(i, 2);
    } else if (name === "cookie") {
      const value = withoutCookie(raw[i + 1]!, cookieName);
      if (value) {
        raw[i + 1] = value;
      } else {
        raw.splice(i, 2);
      }
    }
  }
}

function stripWebHeaders(req: Request, cookieName: string) {
  const cookie = req.headers.get("cookie");
  const value = cookie === null ? undefined : withoutCookie(cookie, cookieName);
  if (!req.headers.has(TOKEN_HEADER) && value === (cookie ?? undefined)) {
    return;
  }
  try {
    req.headers.delete(TOKEN_HEADER);
    if (value) {
      req.headers.set("cookie", value);
    } else {
      req.headers.delete("cookie");
    }
  } catch {
    // Immutable headers (Deno): what Nitro reads next is this property
    const headers = new Headers(req.headers);
    headers.delete(TOKEN_HEADER);
    if (value) {
      headers.set("cookie", value);
    } else {
      headers.delete("cookie");
    }
    Object.defineProperty(req, "headers", { value: headers, configurable: true });
  }
}

function withPeerIP(request: ServerRequest, peer: string | undefined): ServerRequest {
  const ip = normalizeIP(peer);
  if (ip) {
    Object.defineProperty(request, "ip", { value: ip, enumerable: true, configurable: true });
  }
  return request;
}
