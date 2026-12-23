let built = false;

/** Called once a production build has finished in this process. */
export function markBuiltInProcess() {
  built = true;
}

/**
 * Whether this process ran a production build. Frameworks (e.g. TanStack Start) start a preview
 * server from their own `buildApp` hook to prerender, with a new instance of the Nitro plugin.
 */
export function hasBuiltInProcess() {
  return built;
}
