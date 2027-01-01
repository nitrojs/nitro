import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "pathe";
import type { UserConfig } from "vite";
import type { Nitro } from "nitro/types";
import { afterEach, describe, expect, test, vi } from "vitest";
import { nitro } from "../../src/vite.ts";
import serverEntryTemplate from "../../src/build/virtual/server-entry.ts";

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

  test("passes an explicit Vite server port to production defaults", async () => {
    await resolve({ server: { port: 4321 } }, "serve");
    const instance = instances.at(-1)!;
    expect(instance.options._vite?.port).toBe(4321);
    expect(await serverEntryTemplate(instance).template()).toContain(
      'export const serverEntryOptions = {"port":4321};'
    );
  });

  test("preserves an explicit zero port for production defaults", async () => {
    await resolve({ server: { port: 0 } }, "serve");
    const instance = instances.at(-1)!;
    expect(instance.options._vite?.port).toBe(0);
    expect(await serverEntryTemplate(instance).template()).toContain(
      'export const serverEntryOptions = {"port":0};'
    );
  });

  test("does not infer a production port from Vite defaults", async () => {
    await resolve({}, "serve");
    const instance = instances.at(-1)!;
    expect(instance.options._vite?.port).toBeUndefined();
    expect(await serverEntryTemplate(instance).template()).toContain(
      "export const serverEntryOptions = {};"
    );
  });

  test("preserves explicit server-entry options over the inferred port", async () => {
    const instance = {
      options: {
        rootDir: fileURLToPath(new URL("./server-port-fixture/", import.meta.url)),
        _vite: { port: 0 },
        serverEntry: {
          handler: new URL("./server-port-fixture/server.mjs", import.meta.url).href,
        },
        virtual: {},
      },
    } as unknown as Nitro;
    const template = await serverEntryTemplate(instance).template();
    const tmpDir = await mkdtemp(join(tmpdir(), "nitro-vite-port-"));
    try {
      const outputFile = join(tmpDir, "entry.mjs");
      await writeFile(outputFile, template);
      const { serverEntryOptions } = await import(pathToFileURL(outputFile).href);
      expect(serverEntryOptions).toEqual({ port: 4322, hostname: "localhost" });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
