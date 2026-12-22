import type { NitroApp, NitroRuntimeHooks } from "nitro/types";
import type { ServerRequest } from "srvx";
import type { WebSocketHooks } from "h3";
import { HookableCore } from "hookable";
import { appInstance } from "./app-instance.ts";
import { createSubRequest, type FetchContext } from "./sub-request.ts";

// IMPORTANT: virtual imports and user code should be imported last to avoid initialization order issues
import { createNitroApp, initNitroPlugins } from "#nitro/virtual/app";

declare global {
  var __nitro__:
    | Partial<Record<"default" | "prerender" | (string & {}), NitroApp | undefined>>
    | undefined;
}

const APP_ID = import.meta.prerender ? "prerender" : "default";

export function useNitroApp(): NitroApp {
  let instance: NitroApp | undefined = (useNitroApp as any)._instance;
  if (instance) {
    return instance;
  }
  instance = (useNitroApp as any)._instance = appInstance.current = createNitroApp();
  globalThis.__nitro__ = globalThis.__nitro__ || {};
  globalThis.__nitro__[APP_ID] = instance;
  initNitroPlugins(instance);
  return instance;
}

export function useNitroHooks(): NonNullable<NitroApp["hooks"]> {
  const nitroApp = useNitroApp();
  const hooks = nitroApp.hooks;
  if (hooks) {
    return hooks;
  }
  return (nitroApp.hooks = new HookableCore<NitroRuntimeHooks>());
}

/**
 * Call a route of the Nitro app in-process.
 *
 * @param context Context of the request, or the current request (`event.req`) or event to inherit
 *   its context, `runtime` (without `runtime.node`), `waitUntil` and `ip` from. Only the context is
 *   inherited when `resource` is a `Request` passed without `init`.
 */
export function serverFetch(
  resource: string | URL | Request,
  init?: RequestInit,
  context?: FetchContext
): Promise<Response> {
  const req = createSubRequest(resource, init, context);
  const appHandler = useNitroApp().fetch;
  try {
    return Promise.resolve(appHandler(req));
  } catch (error) {
    return Promise.reject(error);
  }
}

// crossws' wire format for handing WebSocket hooks off on the *request*, written
// by h3's `defineWebSocketHandler()`. Read as a bare registry symbol rather than
// via `getWebSocketHooks()` so core runtime keeps no import of `crossws`.
const kWebSocketHooks: unique symbol = /* @__PURE__ */ Symbol.for("crossws.hooks");

export async function resolveWebsocketHooks(req: ServerRequest): Promise<Partial<WebSocketHooks>> {
  // The `crossws` property on the response is best-effort only: any staged
  // response header (a `headers` route rule, CORS, ...) makes h3 rebuild the
  // response, and a rebuild carries none of the original's own properties.
  const res = (await serverFetch(req)) as Response & { crossws?: Partial<WebSocketHooks> };
  const carrier = req as unknown as Record<symbol, Partial<WebSocketHooks> | undefined> & {
    context?: Record<symbol, Partial<WebSocketHooks> | undefined>;
  };
  const hooks = res.crossws ?? carrier[kWebSocketHooks] ?? carrier.context?.[kWebSocketHooks];
  if (hooks && (res.ok || res.status === 101 || res.status === 426)) {
    return hooks;
  }
  return { upgrade: () => res };
}

/**
 * Call a route of the Nitro app in-process for paths starting with `/`, or use global `fetch` otherwise.
 *
 * @param context Context of an in-process request, or the current request (`event.req`) or event to
 *   inherit its context, `runtime` (without `runtime.node`), `waitUntil` and `ip` from.
 */
export function fetch(
  resource: string | URL | Request,
  init?: RequestInit,
  context?: FetchContext
): Promise<Response> {
  if (typeof resource === "string" && resource.charCodeAt(0) === 47) {
    return serverFetch(resource, init, context);
  }
  resource = (resource as any)._request || resource; // unwrap srvx request
  return globalThis.fetch(resource, init);
}
