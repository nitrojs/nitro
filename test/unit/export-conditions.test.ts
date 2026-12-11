import type { NitroOptions } from "nitro/types";
import { describe, expect, it } from "vitest";
import { resolveExportConditionsOptions } from "../../src/config/resolvers/export-conditions.ts";

const isNativeBun = typeof (globalThis as any).Bun !== "undefined";
const isNativeDeno = typeof (globalThis as any).Deno !== "undefined";
const isNativeNode = !isNativeBun && !isNativeDeno;

function createOptions(overrides: Partial<NitroOptions> = {}): NitroOptions {
  return {
    dev: false,
    node: true,
    wasm: true,
    preset: "node-server",
    exportConditions: [],
    ...overrides,
  } as NitroOptions;
}

async function withMockedRuntimeGlobal(name: "Bun" | "Deno", fn: () => Promise<void>) {
  (globalThis as any)[name] = {};
  try {
    await fn();
  } finally {
    delete (globalThis as any)[name];
  }
}

describe("resolveExportConditionsOptions", () => {
  it.runIf(isNativeNode)(
    "does not add a host runtime condition for `nitro-prerender` on Node.js",
    async () => {
      const options = createOptions({ preset: "nitro-prerender" });
      await resolveExportConditionsOptions(options);
      expect(options.exportConditions).toEqual(["production", "wasm", "unwasm", "node"]);
    }
  );

  it.runIf(isNativeNode)(
    "adds `bun` before `node` for `nitro-prerender` under Bun without leaking to other presets",
    async () => {
      await withMockedRuntimeGlobal("Bun", async () => {
        const prerender = createOptions({ preset: "nitro-prerender" });
        await resolveExportConditionsOptions(prerender);
        expect(prerender.exportConditions).toEqual(["bun", "production", "wasm", "unwasm", "node"]);

        const custom = createOptions({ preset: "nitro-prerender", exportConditions: ["custom"] });
        await resolveExportConditionsOptions(custom);
        expect(custom.exportConditions).toEqual([
          "custom",
          "bun",
          "production",
          "wasm",
          "unwasm",
          "node",
        ]);

        const negated = createOptions({ preset: "nitro-prerender", exportConditions: ["!bun"] });
        await resolveExportConditionsOptions(negated);
        expect(negated.exportConditions).toEqual(["production", "wasm", "unwasm", "node"]);

        const nodeServer = createOptions({ preset: "node-server" });
        await resolveExportConditionsOptions(nodeServer);
        expect(nodeServer.exportConditions).toEqual(["production", "wasm", "unwasm", "node"]);
      });
    }
  );

  it.runIf(isNativeNode)(
    "adds `deno` before `node` for `nitro-prerender` under Deno without leaking to other presets",
    async () => {
      await withMockedRuntimeGlobal("Deno", async () => {
        const prerender = createOptions({ preset: "nitro-prerender" });
        await resolveExportConditionsOptions(prerender);
        expect(prerender.exportConditions).toEqual([
          "deno",
          "production",
          "wasm",
          "unwasm",
          "node",
        ]);

        const negated = createOptions({ preset: "nitro-prerender", exportConditions: ["!deno"] });
        await resolveExportConditionsOptions(negated);
        expect(negated.exportConditions).toEqual(["production", "wasm", "unwasm", "node"]);

        const nodeServer = createOptions({ preset: "node-server" });
        await resolveExportConditionsOptions(nodeServer);
        expect(nodeServer.exportConditions).toEqual(["production", "wasm", "unwasm", "node"]);
      });
    }
  );

  it.runIf(isNativeBun)(
    "adds `bun` before `node` for `nitro-prerender` on native Bun without leaking to other presets",
    async () => {
      const prerender = createOptions({ preset: "nitro-prerender" });
      await resolveExportConditionsOptions(prerender);
      expect(prerender.exportConditions).toEqual(["bun", "production", "wasm", "unwasm", "node"]);

      const negated = createOptions({ preset: "nitro-prerender", exportConditions: ["!bun"] });
      await resolveExportConditionsOptions(negated);
      expect(negated.exportConditions).toEqual(["production", "wasm", "unwasm", "node"]);

      const nodeServer = createOptions({ preset: "node-server" });
      await resolveExportConditionsOptions(nodeServer);
      expect(nodeServer.exportConditions).toEqual(["production", "wasm", "unwasm", "node"]);
    }
  );
});
