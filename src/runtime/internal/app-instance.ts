import type { NitroApp } from "nitro/types";

/**
 * Last app created by `useNitroApp()`, for modules that `#nitro/virtual/app` can reach. They must not
 * import `./app.ts`: bundlers can deadlock on a circular import when a plugin uses top-level await.
 *
 * `useNitroApp()` does not read it: this module is kept across dev reloads, which create a new app.
 */
export const appInstance: { current?: NitroApp } = {};
