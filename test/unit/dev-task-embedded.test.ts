import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { serve } from "srvx";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkerAddress } from "env-runner";
import { build, createDevServer, createNitro, prepare } from "../../src/builder.ts";
import { getDevBuildInfo } from "../../src/build/info.ts";
import { listTasks, runTask } from "../../src/task.ts";
import {
  accessDir,
  createLocalToken,
  hashSecret,
  writeGrant,
} from "../../src/dev/access/_store.ts";
import type { Nitro } from "nitro/types";

const builder = (process.env.NITRO_BUILDER as "rollup" | "rolldown" | "rspack") || "rolldown";
// Other runners: `NITRO_TEST_RUNNERS=node-worker,node-process,bun-process,miniflare`
const runners = (process.env.NITRO_TEST_RUNNERS || "node-worker,miniflare").split(",") as any[];

const files: Record<string, string> = {
  "package.json": JSON.stringify({ type: "module" }),
  "tasks/hello.ts": `
    import { defineTask } from "nitro/task";
    export default defineTask({
      meta: { description: "Say hello" },
      run: ({ payload }) => ({ result: { hello: payload.name ?? "world", sawToken: globalThis.__sawToken } }),
    });`,
  "middleware/record.ts": `
    import { defineHandler } from "nitro";
    export default defineHandler((event) => {
      globalThis.__sawToken = event.req.headers.has("x-nitro-dev-token");
    });`,
  "routes/index.ts": `export default () => "app";`,
  "routes/ip.ts": `export default (event) => event.req.ip ?? "none";`,
};

describe.each(runners)(`embedded dev server tasks (${builder}, %s)`, (runner) => {
  const rootDir = mkdtempSync(join(tmpdir(), "nitro-dev-task-embedded-"));
  let nitro: Nitro;
  let devServer: ReturnType<typeof createDevServer>;
  let host: ReturnType<typeof serve>;
  let worker: WorkerAddress;

  beforeAll(async () => {
    for (const [file, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(rootDir, file)), { recursive: true });
      writeFileSync(join(rootDir, file), contents);
    }
    nitro = await createNitro({
      rootDir,
      serverDir: ".",
      builder,
      dev: true,
      compatibilityDate: "latest",
      logLevel: 0,
      experimental: { tasks: true },
      // Miniflare runs with the `cloudflare-dev` preset (which configures it)
      ...(runner === "miniflare" ? { preset: "cloudflare-dev" } : { devServer: { runner } }),
    });
    // Like Nuxt: the framework serves `fetch` from its own server
    devServer = createDevServer(nitro);
    host = serve({ fetch: devServer.fetch, port: 0, hostname: "127.0.0.1", silent: true });
    await host.ready();
    const ready = new Promise<void>((resolve) => nitro.hooks.hook("dev:reload", () => resolve()));
    await prepare(nitro);
    await build(nitro);
    await ready;
    await vi.waitFor(
      async () => {
        worker = (await getDevBuildInfo(rootDir))!.dev!.workerAddress!;
        expect(worker).toBeDefined();
      },
      { timeout: 20_000, interval: 100 }
    );
  }, 90_000);

  afterAll(async () => {
    await host?.close(true);
    await devServer?.close();
    await nitro?.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("lists and runs tasks", async () => {
    expect(await getDevBuildInfo(rootDir).then((info) => info?.dev?.url)).toBeUndefined();
    expect(await listTasks({ cwd: rootDir })).toEqual({ hello: { description: "Say hello" } });
    expect(
      await runTask({ name: "hello", payload: { name: "nitro" }, context: {} }, { cwd: rootDir })
    ).toEqual({ result: { hello: "nitro", sawToken: false } });
  });

  it("passes the client address to the app", async () => {
    const req = Object.assign(new Request("http://localhost/ip"), { ip: "192.0.2.1" });
    expect(await (await devServer.fetch(req)).text()).toBe("192.0.2.1");
  });

  it("refuses other requests", async () => {
    const run = "/_nitro/tasks/hello";
    const tasksURL = new URL((await getDevBuildInfo(rootDir))!.dev!.tasksURL!);
    const tasks = { host: tasksURL.hostname, port: Number(tasksURL.port) };
    expect(tasks.host).toBe("127.0.0.1");
    expect((await send(tasks, run, {})).status).toBe(403);
    expect((await send(tasks, run, { "x-nitro-dev-token": "wrong" })).status).toBe(403);

    const expired = crypto.randomUUID();
    await writeGrant(accessDir(rootDir), {
      kind: "local",
      hash: hashSecret(expired),
      expires: Date.now() - 1,
    });
    expect((await send(tasks, run, { "x-nitro-dev-token": expired })).status).toBe(403);

    const { token, release } = await createLocalToken(accessDir(rootDir));
    try {
      const headers = { "x-nitro-dev-token": token };
      // The worker only answers the dev server, local token or not (workerd has no such check)
      if (runner !== "miniflare") {
        expect((await send(worker, run, {})).status).toBe(403);
        expect((await send(worker, run, headers)).status).toBe(403);
      }

      expect((await send(tasks, "/", headers, "GET")).status).toBe(403);
      expect((await send(tasks, "/_nitro/tasksx", headers)).status).toBe(403);
      expect(
        (await send(tasks, "/_nitro/tasks/../../", headers, "GET")).status
      ).toBeGreaterThanOrEqual(400);
      expect(
        (await send(tasks, "/_nitro/tasks/%2e%2e/", headers, "GET")).status
      ).toBeGreaterThanOrEqual(400);
      expect(
        (
          await send(tasks, run, {
            ...headers,
            origin: "https://site.example",
            "sec-fetch-site": "cross-site",
          })
        ).status
      ).toBe(403);
      expect((await send(tasks, run, headers, "GET")).status).not.toBe(200);
      expect((await send(tasks, run, headers)).status).toBe(200);
    } finally {
      await release();
    }
    expect((await send(tasks, run, { "x-nitro-dev-token": token })).status).toBe(403);
  });
});

describe(`listening dev server tasks (${builder})`, () => {
  const lanIP = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address;

  // Bound to the address of the machine on the network, with a `baseURL` and a custom `buildDir`
  it("lists and runs tasks", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "nitro-dev-task-listen-"));
    for (const [file, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(rootDir, file)), { recursive: true });
      writeFileSync(join(rootDir, file), contents);
    }
    const nitro = await createNitro({
      rootDir,
      serverDir: ".",
      builder,
      dev: true,
      compatibilityDate: "latest",
      logLevel: 0,
      baseURL: "/base/",
      buildDir: ".nitro",
      experimental: { tasks: true },
    });
    const devServer = createDevServer(nitro);
    const server = await devServer.listen({ port: 0, hostname: lanIP || "127.0.0.1" }).ready();
    try {
      const ready = new Promise<void>((resolve) => nitro.hooks.hook("dev:reload", () => resolve()));
      await prepare(nitro);
      await build(nitro);
      await ready;
      await vi.waitFor(
        async () => expect((await getDevBuildInfo(rootDir))?.dev?.url).toBe(server.url),
        { timeout: 20_000, interval: 100 }
      );
      const opts = { cwd: rootDir, buildDir: ".nitro" };
      expect(await listTasks(opts)).toEqual({ hello: { description: "Say hello" } });
      expect(await runTask({ name: "hello", payload: {}, context: {} }, opts)).toEqual({
        result: { hello: "world", sawToken: false },
      });
      expect(readdirSync(accessDir(rootDir))).toEqual([]);
      expect((await getDevBuildInfo(rootDir))?.dev?.tasksURL).toBeUndefined();
    } finally {
      await server.close(true);
      await devServer.close();
      await nitro.close();
      rmSync(rootDir, { recursive: true, force: true });
    }
  }, 90_000);

  it.skipIf(process.platform === "win32" || !!process.versions.bun)(
    "lists and runs tasks with a unix socket listener",
    async () => {
      const rootDir = mkdtempSync(join(tmpdir(), "nitro-dev-task-unix-"));
      for (const [file, contents] of Object.entries(files)) {
        mkdirSync(dirname(join(rootDir, file)), { recursive: true });
        writeFileSync(join(rootDir, file), contents);
      }
      const nitro = await createNitro({
        rootDir,
        serverDir: ".",
        builder,
        dev: true,
        compatibilityDate: "latest",
        logLevel: 0,
        experimental: { tasks: true },
      });
      const devServer = createDevServer(nitro);
      const server = await devServer.listen({ node: { path: join(rootDir, "dev.sock") } }).ready();
      try {
        const ready = new Promise<void>((resolve) =>
          nitro.hooks.hook("dev:reload", () => resolve())
        );
        await prepare(nitro);
        await build(nitro);
        await ready;
        await vi.waitFor(
          async () => expect((await getDevBuildInfo(rootDir))?.dev?.tasksURL).toBeDefined(),
          { timeout: 10_000, interval: 100 }
        );
        expect(await listTasks({ cwd: rootDir })).toEqual({ hello: { description: "Say hello" } });
      } finally {
        await server.close(true);
        await devServer.close();
        await nitro.close();
        rmSync(rootDir, { recursive: true, force: true });
      }
    },
    90_000
  );
});

function send(addr: WorkerAddress, path: string, headers: Record<string, string>, method = "POST") {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({
      ...(addr.socketPath
        ? { socketPath: addr.socketPath }
        : { host: addr.host || "127.0.0.1", port: addr.port }),
      path,
      method,
      headers: { "content-type": "application/json", ...headers },
      agent: false,
    });
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, body }));
    });
    req.on("error", reject);
    req.end(method === "POST" ? "{}" : undefined);
  });
}
