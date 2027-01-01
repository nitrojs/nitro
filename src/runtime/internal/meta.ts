import type { NitroRouteMeta } from "nitro/types";

/**
 * Define statically analyzable metadata for the current route.
 *
 * @experimental
 */
export function defineRouteMeta(meta: NitroRouteMeta): NitroRouteMeta {
  return meta;
}
