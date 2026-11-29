import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "pathe";
import type { ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { nitro } from "../../src/vite.ts";

const { createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

describe("vite: scheduledTasks reload", { concurrent: false }, () => {
  let server: ViteDevServer;
  let serverURL: string;
  let rootDir: string;
  let logFile: string;
  const tmpDir = fileURLToPath(new URL(".tmp", import.meta.url));

  const renderTask = (version: string) => `import { appendFileSync } from "node:fs";
import { defineTask } from "nitro/task";

export default defineTask({
  meta: { name: "tick", description: ${JSON.stringify(version)} },
  run() {
    appendFileSync(${JSON.stringify(logFile)}, ${JSON.stringify(`${version}\n`)});
    return { result: ${JSON.stringify(version)} };
  },
});
`;

  const renderRoute = (version: string) => `export default () => ${JSON.stringify(version)};\n`;

  beforeAll(async () => {
    vi.stubEnv("TEST", "");
    mkdirSync(tmpDir, { recursive: true });
    rootDir = mkdtempSync(join(tmpDir, "scheduled-tasks-reload-"));
    logFile = join(rootDir, "ticks.log");
    writeFileSync(logFile, "");
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({ type: "module" }));
    mkdirSync(join(rootDir, "routes"), { recursive: true });
    mkdirSync(join(rootDir, "tasks"), { recursive: true });
    writeFileSync(join(rootDir, "routes/hello.ts"), renderRoute("hello-v1"));
    writeFileSync(join(rootDir, "tasks/tick.ts"), renderTask("v1"));

    server = await createServer({
      root: rootDir,
      configFile: false,
      logLevel: "warn",
      plugins: [
        nitro({
          serverDir: "./",
          experimental: { tasks: true },
          scheduledTasks: { "*/2 * * * * *": "tick" },
        }),
      ],
    });
    await server.listen("0" as unknown as number);
    const addr = server.httpServer?.address() as { port: number; address: string; family: string };
    serverURL = `http://${addr.family === "IPv6" ? `[${addr.address}]` : addr.address}:${addr.port}`;
  }, 30_000);

  afterAll(async () => {
    await server?.close().catch(() => {});
    vi.unstubAllEnvs();
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("stops previous scheduled cron jobs when files change and dev worker reloads", async () => {
    expect(await fetch(`${serverURL}/hello`).then((r) => r.text())).toBe("hello-v1");

    await vi.waitFor(
      () => {
        const lines = readFileSync(logFile, "utf8").split("\n").filter(Boolean);
        expect(lines.length).toBeGreaterThanOrEqual(1);
        expect(lines).toContain("v1");
      },
      { timeout: 6000, interval: 100 }
    );

    // 1) Modify task file (invalidates task module + dev-entry)
    writeFileSync(join(rootDir, "tasks/tick.ts"), renderTask("v2"));
    await vi.waitFor(
      async () => {
        const res = await fetch(`${serverURL}/_nitro/tasks`);
        expect(res.ok).toBe(true);
        const data = (await res.json()) as { tasks?: { tick?: { description?: string } } };
        expect(data.tasks?.tick?.description).toBe("v2");
      },
      { timeout: 6000, interval: 100 }
    );
    writeFileSync(logFile, "");

    // 2) Modify route file (invalidates routing/app + dev-entry)
    writeFileSync(join(rootDir, "routes/hello.ts"), renderRoute("hello-v2"));
    await vi.waitFor(
      async () => {
        expect(await fetch(`${serverURL}/hello`).then((r) => r.text())).toBe("hello-v2");
      },
      { timeout: 5000, interval: 100 }
    );
    writeFileSync(logFile, "");

    // Wait for one scheduled tick and give any duplicate timers in the same tick window time to fire
    await vi.waitFor(
      () => {
        const lines = readFileSync(logFile, "utf8").split("\n").filter(Boolean);
        expect(lines.length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 6000, interval: 50 }
    );
    await new Promise((resolve) => setTimeout(resolve, 250));

    const linesAfterReload = readFileSync(logFile, "utf8").split("\n").filter(Boolean);
    expect(linesAfterReload).toEqual(["v2"]);
  }, 30_000);
});
