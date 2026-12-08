export function connect(): never {
  throw new Error(
    "[nitro] `connect` from `cloudflare:sockets` is not available during prerendering."
  );
}
