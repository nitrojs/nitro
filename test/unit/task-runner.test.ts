import http from "node:http";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterAll, describe, expect, it, vi } from "vitest";
import { listTasks, runTask } from "../../src/task.ts";
import { accessDir, hashSecret } from "../../src/dev/access/_store.ts";

describe("task runner devFetch", () => {
  const migrateEvent = { name: "db:migrate", payload: {}, context: {} };
  const cleanups: Array<() => Promise<void> | void> = [];

  afterAll(async () => {
    for (const cleanup of cleanups) {
      await cleanup();
    }
  });

  // A dev server that accepts connections but never responds, like a
  // stalled dev server whose pid is still alive.
  async function stalledDevServer(handler: http.RequestListener = () => {}) {
    const cwd = await mkdtemp(join(tmpdir(), "nitro-task-test-"));
    cleanups.push(() => rm(cwd, { recursive: true, force: true }));

    const server = http.createServer(handler);
    cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    const buildDir = join(cwd, "node_modules/.nitro");
    await mkdir(buildDir, { recursive: true });
    await writeFile(
      join(buildDir, "nitro.dev.json"),
      JSON.stringify({ dev: { pid: process.pid, url: `http://[::]:${port}/` } })
    );

    return { cwd, port };
  }

  it("sends a local token of the dev server, removed afterwards", async () => {
    const { cwd, port } = await stalledDevServer();
    const request = vi.spyOn(http, "request");
    const call = listTasks({ cwd }).catch(() => {});
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    const [url, options] = request.mock.calls[0] as [string, { headers?: Record<string, string> }];
    expect(url).toBe(`http://localhost:${port}/_nitro/tasks`);
    const token = options.headers?.["x-nitro-dev-token"];
    const file = `local-${hashSecret(token!)}.json`;
    expect(await readdir(accessDir(cwd))).toEqual([file]);
    (request.mock.results[0].value as http.ClientRequest).destroy();
    await call;
    expect(await readdir(accessDir(cwd))).toEqual([]);
    request.mockRestore();
  }, 5000);

  it("fails without the dev server URL", async () => {
    const { cwd } = await stalledDevServer();
    await writeFile(
      join(cwd, "node_modules/.nitro/nitro.dev.json"),
      JSON.stringify({ dev: { pid: process.pid } })
    );
    await expect(listTasks({ cwd })).rejects.toThrow(/Missing dev server info/);
  }, 5000);

  // https://github.com/unjs/nitro/issues/4292
  it("rejects instead of hanging when the dev server socket stalls", async () => {
    const { cwd } = await stalledDevServer();
    await expect(listTasks({ cwd, timeout: 200 })).rejects.toThrow(/timed out/i);
  }, 5000);

  it.each([
    ["an empty body", 200, ""],
    ["a body that is not JSON", 200, "<html>"],
    ["no content", 204, ""],
  ])(
    "rejects a response with %s",
    async (_, status, body) => {
      const { cwd } = await stalledDevServer((_req, res) => res.writeHead(status).end(body));
      await expect(listTasks({ cwd })).rejects.toThrow(/not JSON/);
      expect(await readdir(accessDir(cwd))).toEqual([]);
    },
    5000
  );

  it.each([
    [302, "Found"],
    [304, "Not Modified"],
  ])(
    "rejects a %s response",
    async (status, message) => {
      const { cwd } = await stalledDevServer((_req, res) =>
        res.writeHead(status, status === 302 ? { location: "/" } : {}).end("{}")
      );
      await expect(listTasks({ cwd })).rejects.toThrow(message);
    },
    5000
  );

  it("honours an opt-in timeout for runTask", async () => {
    const { cwd } = await stalledDevServer();
    await expect(runTask(migrateEvent, { cwd, timeout: 200 })).rejects.toThrow(/timed out/i);
  }, 5000);

  // The socket stays idle for as long as the task runs, so only listTasks may
  // carry a default. Read the request options rather than waiting 30s for it.
  it("defaults the timeout for listTasks but not for runTask", async () => {
    const { cwd } = await stalledDevServer();
    const request = vi.spyOn(http, "request");

    const requested = async (call: Promise<unknown>) => {
      call.catch(() => {});
      await vi.waitFor(() => expect(request).toHaveBeenCalled());
      const [, options] = request.mock.calls[0] as [unknown, { timeout?: number }];
      (request.mock.results[0].value as http.ClientRequest).destroy();
      request.mockClear();
      return options;
    };

    expect(await requested(listTasks({ cwd }))).toHaveProperty("timeout", 30_000);
    expect(await requested(runTask(migrateEvent, { cwd }))).not.toHaveProperty("timeout");
    expect(await requested(runTask(migrateEvent, { cwd, timeout: 200 }))).toHaveProperty(
      "timeout",
      200
    );

    request.mockRestore();
  }, 5000);
});
