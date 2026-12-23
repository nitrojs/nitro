import type { Duplex } from "node:stream";
import type { ServerPlugin, ServerRequest } from "srvx";
import type { Grant } from "./_grants.ts";
import type { DevAccess, DevAccessMode } from "./guard.ts";
import { STATUS_CODES } from "node:http";
import { handleSocketErrors } from "../_socket.ts";
import { type NodeIncomingRequest, nodeAccessContext, serverAccessContext } from "./_request.ts";

const requestGrants = new WeakMap<Request, Grant>();

/** srvx plugin running the access guard before any other middleware (WebSocket upgrades included). */
export function accessPlugin(access: DevAccess, mode: DevAccessMode): ServerPlugin {
  return (server) => {
    server.options.middleware.unshift((req, next) => guardFetch(access, req, mode, next));
  };
}

/** Run the access guard on a request received by a srvx server, then `next` if allowed. */
export async function guardFetch(
  access: DevAccess,
  req: ServerRequest,
  mode: DevAccessMode,
  next: () => Response | Promise<Response>
): Promise<Response> {
  const { response, grant } = await access.check(serverAccessContext(req), mode);
  if (response) {
    return response;
  }
  if (!grant) {
    return next();
  }
  const node = req.runtime?.node;
  if (node) {
    trackNodeConnection(access, grant, node.req.socket, node.res);
    return next();
  }
  requestGrants.set(req, grant);
  const res = await next();
  // Upgrades are answered by the runtime (the WebSocket is tracked by the dev server)
  return req.headers.get("upgrade") ? res : trackResponse(access, grant, res);
}

/**
 * Run the access guard on a Node.js request handled by a bundler's dev server (Vite, Rsbuild).
 *
 * @returns The response to send instead of handling the request, if refused.
 */
export async function checkNodeRequest(
  access: DevAccess,
  req: NodeIncomingRequest,
  res: { once(event: "close", listener: () => void): unknown },
  mode: DevAccessMode
): Promise<Response | undefined> {
  const { response, grant } = await access.check(nodeAccessContext(req), mode);
  if (grant) {
    trackNodeConnection(access, grant, req.socket, res);
  }
  return response;
}

/**
 * Run the access guard on a Node.js WebSocket upgrade. A refused upgrade is answered and closed.
 * Call it before any other async step of an `upgrade` listener: it handles the socket errors.
 *
 * @returns Whether the upgrade can go on (`false` once the socket is closed).
 */
export async function checkNodeUpgrade(
  access: DevAccess,
  req: NodeIncomingRequest,
  socket: Duplex,
  mode: DevAccessMode
): Promise<boolean> {
  handleSocketErrors(socket);
  try {
    const { response, grant } = await access.check(nodeAccessContext(req), mode);
    if (socket.destroyed) {
      return false;
    }
    if (response) {
      await sendSocketResponse(socket, response).catch(() => socket.destroy());
      return false;
    }
    if (grant) {
      trackNodeConnection(access, grant, socket);
    }
    return true;
  } catch {
    socket.destroy();
    return false;
  }
}

/** Approval a request was allowed with (Bun and Deno WebSockets, to close them on revocation). */
export function requestGrant(req: Request): Grant | undefined {
  return requestGrants.get(req);
}

function trackNodeConnection(
  access: DevAccess,
  grant: Grant,
  socket: Duplex | undefined,
  res?: { once(event: "close", listener: () => void): unknown; destroyed?: boolean }
) {
  if (!socket || socket.destroyed || res?.destroyed) {
    return;
  }
  const untrack = access.state.grants.track(grant, () => socket.destroy());
  (res || socket).once("close", untrack);
}

function trackResponse(access: DevAccess, grant: Grant, res: Response): Response {
  if (!res?.body) {
    return res;
  }
  let untrack: (() => void) | undefined;
  const body = res.body.pipeThrough(
    new TransformStream({
      start(controller) {
        untrack = access.state.grants.track(grant, () =>
          controller.error(new Error("Access revoked"))
        );
      },
      flush() {
        untrack?.();
      },
      cancel() {
        untrack?.();
      },
    })
  );
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

async function sendSocketResponse(socket: Duplex, res: Response) {
  const body = Buffer.from(await res.arrayBuffer());
  const head = [
    `HTTP/1.1 ${res.status} ${STATUS_CODES[res.status] || ""}`,
    ...[...res.headers].map(([name, value]) => `${name}: ${value}`),
    `content-length: ${body.length}`,
    "connection: close",
    "",
    "",
  ].join("\r\n");
  socket.end(Buffer.concat([Buffer.from(head), body]));
}
