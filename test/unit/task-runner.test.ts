import http from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterAll, describe, expect, it, vi } from "vitest";
import { listTasks, runTask } from "../../src/task.ts";
import { resolveStateDir, writeStateFile } from "../../src/dev/access/_store.ts";

describe("task runner devFetch", () => {
  const migrateEvent = { name: "db:migrate", payload: {}, context: {} };
  const cleanups: Array<() => Promise<void> | void> = [];

  afterAll(async () => {
    for (const cleanup of cleanups) {
      await cleanup();
    }
  });

  // A worker socket that accepts connections but never responds, like a
  // stalled dev server whose pid is still alive.
  async function stalledDevServer() {
    const cwd = await mkdtemp(join(tmpdir(), "nitro-task-test-"));
    cleanups.push(() => rm(cwd, { recursive: true, force: true }));

    const socketPath = join(cwd, "worker.sock");
    const server = http.createServer(() => {});
    cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));

    const buildDir = join(cwd, "node_modules/.nitro");
    await mkdir(buildDir, { recursive: true });
    await writeFile(
      join(buildDir, "nitro.dev.json"),
      JSON.stringify({
        dev: { pid: process.pid, workerAddress: { socketPath } },
      })
    );
    // The dev worker only answers its dev server and `nitro task` (which reads its secret)
    await writeStateFile(resolveStateDir(cwd), "worker.json", {
      pid: process.pid,
      secret: "worker-secret",
    });

    return cwd;
  }

  it("sends the secret of the dev worker", async () => {
    const cwd = await stalledDevServer();
    const request = vi.spyOn(http, "request");
    listTasks({ cwd }).catch(() => {});
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    const [, options] = request.mock.calls[0] as [unknown, { headers?: Record<string, string> }];
    expect(options.headers?.["x-nitro-worker-secret"]).toBe("worker-secret");
    (request.mock.results[0].value as http.ClientRequest).destroy();
    request.mockRestore();
  }, 5000);

  it("fails without the dev worker state", async () => {
    const cwd = await stalledDevServer();
    await rm(resolveStateDir(cwd), { recursive: true });
    await expect(listTasks({ cwd })).rejects.toThrow(/dev worker state/);
  }, 5000);

  // https://github.com/unjs/nitro/issues/4292
  it("rejects instead of hanging when the dev server socket stalls", async () => {
    const cwd = await stalledDevServer();
    await expect(listTasks({ cwd, timeout: 200 })).rejects.toThrow(/timed out/i);
  }, 5000);

  it("honours an opt-in timeout for runTask", async () => {
    const cwd = await stalledDevServer();
    await expect(runTask(migrateEvent, { cwd, timeout: 200 })).rejects.toThrow(/timed out/i);
  }, 5000);

  // The socket stays idle for as long as the task runs, so only listTasks may
  // carry a default. Read the request options rather than waiting 30s for it.
  it("defaults the timeout for listTasks but not for runTask", async () => {
    const cwd = await stalledDevServer();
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
