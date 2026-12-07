import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "pathe";
import type { ViteDevServer } from "vite";
import { describe, test, expect, beforeAll, afterAll, vi } from "vitest";

const { createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

describe("vite: scheduled tasks across dev reloads", () => {
  let server: ViteDevServer;
  let serverURL: string;

  const rootDir = fileURLToPath(new URL("./scheduled-tasks-reload-fixture", import.meta.url));
  const versionFile = join(rootDir, "api/version.ts");
  const originalContent = readFileSync(versionFile, "utf-8");

  beforeAll(async () => {
    // The schedule runner is disabled under `TEST`
    vi.stubEnv("TEST", "");
    process.chdir(rootDir);
    server = await createServer({ root: rootDir, logLevel: "warn" });
    await server.listen("0" as unknown as number);
    const addr = server.httpServer?.address() as { port: number; address: string; family: string };
    serverURL = `http://${addr.family === "IPv6" ? `[${addr.address}]` : addr.address}:${addr.port}`;
  }, 30_000);

  afterAll(async () => {
    writeFileSync(versionFile, originalContent);
    await server?.close();
    vi.unstubAllEnvs();
  });

  const fetchJSON = (path: string) => fetch(serverURL + path).then((r) => r.json());

  test("runs each scheduled tick once after reloads (#5193)", async () => {
    expect(await fetchJSON("/api/version")).toEqual({ version: 0 });

    for (let version = 1; version <= 3; version++) {
      // Edits closer together than the watcher's throttle are coalesced
      await new Promise((resolve) => setTimeout(resolve, 200));
      writeFileSync(versionFile, originalContent.replace("version: 0", `version: ${version}`));
      await vi.waitFor(async () => expect(await fetchJSON("/api/version")).toEqual({ version }), {
        timeout: 5000,
        interval: 100,
      });
    }

    const start = Math.floor(Date.now() / 1000) + 1;
    await new Promise((resolve) => setTimeout(resolve, 3500));
    const ticks = ((await fetchJSON("/api/ticks")) as number[]).filter((t) => t >= start);

    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks).toEqual([...new Set(ticks)]);
  }, 30_000);
});
