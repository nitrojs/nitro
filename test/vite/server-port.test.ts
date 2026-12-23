import { fileURLToPath } from "node:url";
import type { UserConfig } from "vite";
import type { Nitro } from "nitro/types";
import { afterEach, describe, expect, test, vi } from "vitest";
import { nitro } from "../../src/vite.ts";

const { resolveConfig } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

const rootDir = fileURLToPath(new URL("./server-port-fixture", import.meta.url));

describe("vite: server port", () => {
  const instances: Nitro[] = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(instances.splice(0).map((instance) => instance.close()));
  });

  function resolve(userConfig: UserConfig, mode: "serve" | "preview") {
    vi.stubEnv("PORT", "");
    return resolveConfig(
      {
        root: rootDir,
        configFile: false,
        logLevel: "silent",
        ...userConfig,
        plugins: [nitro(), { name: "capture", nitro: { setup: (n) => void instances.push(n) } }],
      },
      "serve",
      "production",
      "production",
      mode === "preview"
    );
  }

  test("preview defaults to port 3000", async () => {
    const config = await resolve({}, "preview");
    expect(config.preview.port).toBe(3000);
  });

  test("preview respects port 0", async () => {
    const config = await resolve({ preview: { port: 0 } }, "preview");
    expect(config.preview.port).toBe(0);
  });

  test("dev server defaults to port 3000", async () => {
    const config = await resolve({}, "serve");
    expect(config.server.port).toBe(3000);
  });

  test("dev server respects port 0", async () => {
    const config = await resolve({ server: { port: 0 } }, "serve");
    expect(config.server.port).toBe(0);
  });
});
