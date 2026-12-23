import { defineConfig } from "nitro";

export default defineConfig({
  preset: "cloudflare-module",
  compatibilityDate: "2026-07-01",
  serverDir: ".",
  cloudflare: {
    wranglerEnv: "test",
    wrangler: {
      vars: { INLINE_TOP: "inline-top" },
      env: { test: { vars: { INLINE_ENV: "inline-env" } } },
    },
  },
});
