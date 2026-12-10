import { fileURLToPath } from "node:url";
import { resolve } from "pathe";
import { describe, expect, it } from "vitest";
import { resolveRunnerDeps } from "../../src/dev/runner-deps.ts";
import type { Nitro } from "nitro/types";

const rootDir = fileURLToPath(new URL("../../", import.meta.url));

function createNitroStub(cloudflare?: Nitro["options"]["cloudflare"]): Nitro {
  return {
    options: {
      rootDir,
      deps: undefined,
      cloudflare,
    },
  } as unknown as Nitro;
}

async function resolveMiniflareOptions(cloudflare?: Nitro["options"]["cloudflare"]) {
  const deps = await resolveRunnerDeps(createNitroStub(cloudflare), "miniflare");
  return deps.miniflareOptions as Record<string, unknown> | undefined;
}

describe("resolveRunnerDeps (miniflare)", () => {
  it("defaults `miniflareOptions.defaultPersistRoot` without cloudflare options", async () => {
    expect(await resolveMiniflareOptions()).toEqual({
      defaultPersistRoot: resolve(rootDir, ".wrangler/state/v3"),
    });
  });

  // Regression: https://github.com/nitrojs/nitro/issues/5264
  // The dev runner drops Wrangler bindings it cannot emulate (for example a
  // Durable Object whose `script_name` names another Worker) and advises
  // passing them via `miniflareOptions`, so Nitro must forward that option.
  it("forwards `cloudflare.miniflareOptions` to the dev runner", async () => {
    const durableObjects = {
      ROOM: { className: "RoomObject", scriptName: "realtime-worker" },
    };
    expect(
      await resolveMiniflareOptions({
        wrangler: {
          name: "web-worker",
          durable_objects: {
            bindings: [{ class_name: "RoomObject", name: "ROOM", script_name: "realtime-worker" }],
          },
        },
        miniflareOptions: { durableObjects },
      })
    ).toEqual({
      defaultPersistRoot: resolve(rootDir, ".wrangler/state/v3"),
      durableObjects,
    });
  });

  it("lets `cloudflare.miniflareOptions` override the default persist root", async () => {
    expect(
      await resolveMiniflareOptions({
        miniflareOptions: { defaultPersistRoot: "/tmp/custom-state" },
      })
    ).toEqual({ defaultPersistRoot: "/tmp/custom-state" });
  });
});
