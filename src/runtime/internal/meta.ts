import type { NitroRouteMeta } from "nitro/types";
import type { H3Event } from "h3";

/**
 * Define statically analyzable metadata for the current route.
 *
 * @experimental
 */
export function defineRouteMeta(meta: NitroRouteMeta): NitroRouteMeta {
  return meta;
}

/**
 * Get the metadata of the route matched to an event.
 *
 * @experimental
 */
export function getRouteMeta(event: H3Event): NitroRouteMeta | undefined {
  return event.context.matchedRoute?.meta as NitroRouteMeta | undefined;
}
