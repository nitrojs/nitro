import type { H3Event } from "h3";
import type { NitroRouteMeta } from "nitro/types";

/**
 * Get the metadata of the matched route, or an empty object when there is no match.
 */
export function getRouteMeta<T extends NitroRouteMeta = NitroRouteMeta>(event: H3Event): T {
  return (event.context.matchedRoute?.meta as T | undefined) ?? ({} as T);
}
