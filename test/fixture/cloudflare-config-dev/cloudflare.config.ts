// Auto-detects the `cloudflare` preset (the dev runner reads the Worker config from this file).
// `$DurableObject` is declared by Nitro, as the test enables WebSockets.
export default ({ mode }: { mode?: string }) => ({
  worker: {
    name: "nitro-cloudflare-config-dev",
    compatibilityDate: "2026-07-01",
    env: {
      TEST_KV: { type: "kv", id: "test-kv" },
      TEST_MODE: { type: "text", value: mode },
    },
  },
});
