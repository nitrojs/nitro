import type { ServerRequest } from "srvx";

export type ParentRequest = Pick<ServerRequest, "runtime" | "waitUntil" | "ip">;

export function inheritRequest(
  req: ServerRequest,
  resource: string | URL | Request,
  parent: ParentRequest | undefined
): void {
  // A `Request` dispatched as-is keeps its own metadata
  if (!parent || req === resource) {
    return;
  }
  if (parent.runtime) {
    // `runtime.node` holds the parent's Node.js `req` / `res`, which a sub-request must not write to
    const { node: _node, ...runtime } = parent.runtime;
    req.runtime = runtime;
  }
  if (parent.waitUntil) {
    req.waitUntil = parent.waitUntil;
  }
  if (parent.ip !== undefined) {
    req.ip = parent.ip;
  }
}
