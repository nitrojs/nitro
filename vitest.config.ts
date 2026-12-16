import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

process.env.NODE_ENV = "production";

// Dev servers keep approved devices and secrets in a per-user state directory
process.env.XDG_STATE_HOME = join(tmpdir(), "nitro-test-state");

export default defineConfig({
  // Vite does not set the `bun` export condition on Bun (e.g. for `srvx` and `crossws/server`)
  environments: "Bun" in globalThis ? { ssr: { resolve: { conditions: ["bun"] } } } : undefined,
  test: {
    testTimeout: 30_000,
    coverage: {
      reporter: ["text", "clover", "json"],
      include: ["src/**/*.ts", "!src/types/**/*.ts"],
    },
    include: ["test/**/*.test.ts"],
  },
});
