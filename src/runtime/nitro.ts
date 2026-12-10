// Config
import type { NitroConfig } from "nitro/types";
import type { ServerRequestContext } from "srvx";
import { toRequest, type H3EventContext } from "h3";
import { inheritRequest, type ParentRequest } from "./internal/sub-request.ts";

export function defineConfig(config: Omit<NitroConfig, "rootDir">): Omit<NitroConfig, "rootDir"> {
  return config;
}

// Type (only) helpers
export { definePlugin } from "./internal/plugin.ts";
export { defineRouteMeta } from "./internal/meta.ts";
export { defineErrorHandler } from "./internal/error/utils.ts";
export { defineServerEntry } from "./internal/server-entry.ts";

// H3
export {
  defineHandler,
  defineMiddleware,
  defineWebSocketHandler,
  html,
  HTTPError,
  HTTPResponse,
} from "h3";
export type { H3Event, EventHandlerRequest, EventHandlerWithFetch } from "h3";

// srvx
export type { FastResponse } from "srvx";

// Runtime
/**
 * Call a route of the Nitro app in-process.
 *
 * @param parent Request to inherit `runtime` (without `runtime.node`), `waitUntil` and `ip` from,
 *   such as `event.req`. Ignored when `resource` is a `Request` passed without `init`.
 */
export function serverFetch(
  resource: string | URL | Request,
  init?: RequestInit,
  context?: ServerRequestContext | H3EventContext,
  parent?: ParentRequest
): Promise<Response> {
  const nitro =
    globalThis.__nitro__?.default ||
    globalThis.__nitro__?.prerender ||
    globalThis.__nitro_builder__;
  if (!nitro) {
    return Promise.reject(new Error("Nitro instance is not available."));
  }
  const req = toRequest(resource, init);
  req.context = { ...req.context, ...context } as ServerRequestContext;
  inheritRequest(req, resource, parent);
  try {
    return Promise.resolve(nitro.fetch(req));
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * Call a route of the Nitro app in-process for paths starting with `/`, or use global `fetch` otherwise.
 *
 * @param parent Request to inherit `runtime` (without `runtime.node`), `waitUntil` and `ip` from
 *   for in-process calls, such as `event.req`.
 */
export function fetch(
  resource: string | URL | Request,
  init?: RequestInit,
  context?: ServerRequestContext | H3EventContext,
  parent?: ParentRequest
): Promise<Response> {
  if (typeof resource === "string" && resource.charCodeAt(0) === 47) {
    return serverFetch(resource, init, context, parent);
  }
  resource = (resource as any)._request || resource; // unwrap srvx request
  return globalThis.fetch(resource, init);
}
