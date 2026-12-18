import type { H3EventContext, HTTPEvent } from "h3";
import type { ServerRequest, ServerRequestContext } from "srvx";
import { toRequest } from "h3";

/**
 * Context of an in-process request: either a context object, or the current
 * request (`event.req`) or event, whose context, `runtime` (without
 * `runtime.node`), `waitUntil` and `ip` the in-process request inherits.
 */
export type FetchContext = ServerRequestContext | H3EventContext | ServerRequest | HTTPEvent;

export function createSubRequest(
  resource: string | URL | Request,
  init: RequestInit | undefined,
  context: FetchContext | undefined
): ServerRequest {
  const req = toRequest(resource, init);
  const parent = getParentRequest(context);
  if (!parent) {
    req.context = { ...req.context, ...context } as ServerRequestContext;
    return req;
  }
  req.context = {
    ...req.context,
    ...((context as { context?: ServerRequestContext }).context ?? parent.context),
  };
  // A `Request` dispatched as-is keeps its own metadata
  if (req === resource) {
    return req;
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
  return req;
}

/**
 * Add keys to the context of an in-process request, keeping the parent
 * request of `context` (if any) to inherit from.
 */
export function extendFetchContext(
  context: FetchContext | undefined,
  extra: ServerRequestContext
): FetchContext {
  const parent = getParentRequest(context);
  if (!parent) {
    return { ...context, ...extra } as ServerRequestContext;
  }
  return {
    req: parent,
    context: {
      ...((context as { context?: ServerRequestContext }).context ?? parent.context),
      ...extra,
    },
  } as HTTPEvent;
}

function getParentRequest(context: FetchContext | undefined): ServerRequest | undefined {
  if (context instanceof Request) {
    return context as ServerRequest;
  }
  const req = (context as HTTPEvent | undefined)?.req;
  return req instanceof Request ? req : undefined;
}
