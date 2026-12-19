import { describe, expect, it } from "vitest";
import { createNitroEnvironment, createServiceEnvironment } from "../../src/build/vite/env.ts";

function createCtx() {
  return {
    _isVitest: true,
    bundlerConfig: { base: { noExternal: [] } },
    nitro: {
      options: {
        dev: false,
        node: true,
        rootDir: process.cwd(),
        buildDir: "/tmp/nitro-build",
        devServer: { runner: "node-worker" },
        exportConditions: ["production", "wasm", "unwasm", "node"],
        experimental: {},
      },
    },
  } as any;
}

describe("vite service environment conditions", () => {
  it("does not resolve `wasm`/`unwasm` conditions without the unwasm plugin (#5150)", () => {
    const ctx = createCtx();
    const service = createServiceEnvironment(ctx, "ssr", { entry: "./service.ts" });
    expect(service.resolve!.conditions).toEqual(["production", "node"]);
    expect(service.resolve!.externalConditions).toEqual(["node"]);
  });

  it("keeps `wasm`/`unwasm` conditions in the nitro environment", () => {
    const nitro = createNitroEnvironment(createCtx());
    expect(nitro.resolve!.conditions).toEqual(["production", "wasm", "unwasm", "node"]);
  });
});
