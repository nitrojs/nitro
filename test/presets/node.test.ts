import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { request } from "node:http";
import { execa } from "execa";
import { getRandomPort } from "get-port-please";
import { resolve } from "pathe";
import { isBun, isWindows } from "std-env";
import { describe, expect, it } from "vitest";
import { setupTest, startServer, testNitro } from "../tests.ts";
import { testCloseHook } from "./_close-hook.ts";
import { testListenError } from "./_listen-error.ts";
import { testUnixSocket } from "./_unix-socket.ts";
import { waitForServer } from "./_wait-for-server.ts";

// Tests spawning the output are skipped on Bun: under `bun --bun`, `node` resolves to Bun,
// where the crossws Node.js adapter refuses to run (the `bun` preset is the native path)

const presetFixturesDir = resolve(import.meta.dirname, "fixtures");

describe("nitro:preset:node-middleware", async () => {
  const ctx = await setupTest("node-middleware");

  testNitro(ctx, async () => {
    const entryPath = resolve(ctx.outDir, "server/index.mjs");
    const entry = await import(entryPath);
    expect(entry.middleware).toBeTypeOf("function");
    expect(entry).toHaveProperty("handleUpgrade");

    await startServer(ctx, entry.middleware);

    return async ({ url, ...opts }) => {
      const res = await ctx.fetch(url, opts);
      return res;
    };
  });

  it("should handle nested cached route rules", async () => {
    const cached = await ctx.fetch("/rules/_/noncached/cached");
    expect(cached.headers.get("etag")).toBeDefined();

    const noncached = await ctx.fetch("/rules/_/noncached/noncached");
    expect(noncached.headers.get("etag")).toBeNull();

    const cached2 = await ctx.fetch("/rules/_/cached/cached");
    expect(cached2.headers.get("etag")).toBeDefined();

    const noncached2 = await ctx.fetch("/rules/_/cached/noncached");
    expect(noncached2.headers.get("etag")).toBeNull();
  });

  it("should trace externals", () => {
    const serverNodeModules = resolve(ctx.outDir, "server/node_modules");
    expect(existsSync(resolve(serverNodeModules, "@fixture/nitro-utils/extra.mjs"))).toBe(true);
    // required from a bundled CommonJS package (https://github.com/nitrojs/nitro/issues/4093)
    expect(existsSync(resolve(serverNodeModules, "@fixture/nitro-native-mock/index.js"))).toBe(
      true
    );
  });

  it("writes the entry chunk as server entry of the build info", async () => {
    const buildInfo = JSON.parse(await readFile(resolve(ctx.outDir, "nitro.json"), "utf8"));
    expect(buildInfo.serverEntry).toBe("server/index.mjs");
  });

  // Bun names chunks itself (`_chunks/[name]-[hash].mjs`)
  it.skipIf(process.env.NITRO_BUILDER === "bun")("names chunks by their modules", () => {
    const serverDir = resolve(ctx.outDir, "server");
    for (const file of [
      "_routes/api/echo.mjs",
      "_tasks/test.mjs",
      "_libs/unstorage.mjs",
      "_wasm/sum.mjs",
    ]) {
      expect(existsSync(resolve(serverDir, file)), file).toBe(true);
    }
  });
});

describe("nitro:preset:node-middleware without source maps", async () => {
  const ctx = await setupTest("node-middleware", {
    outDirSuffix: "-no-sourcemaps",
    config: { sourcemap: false },
  });

  it("does not publish maps for an opt-out build", async () => {
    const entryPath = resolve(ctx.outDir, "server/index.mjs");
    expect(ctx.nitro?.options.sourcemap).toBe(false);
    expect(existsSync(`${entryPath}.map`)).toBe(false);
    expect(await readFile(entryPath, "utf8")).not.toContain("sourceMappingURL=");
    expect(await readFile(entryPath, "utf8")).not.toContain("setSourceMapsEnabled");
    expect(existsSync(resolve(ctx.outDir, "server/_app.mjs"))).toBe(false);
  });
});

describe("nitro:preset:node-server", async () => {
  const ctx = await setupTest("node-server", {
    config: {
      sourcemap: true,
      features: { websocket: true },
      plugins: [resolve(presetFixturesDir, "source-map-static-plugin.ts")],
      handlers: [
        {
          route: "/_sourcemap-static",
          handler: resolve(presetFixturesDir, "source-map-static-route.ts"),
        },
        { route: "/_ws", handler: resolve(presetFixturesDir, "websocket.ts") },
        { route: "/_ws-protocol", handler: resolve(presetFixturesDir, "websocket-protocol.ts") },
        { route: "/_ws-denied", handler: resolve(presetFixturesDir, "websocket-denied.ts") },
        { route: "/_ws-flag/**", ws: true, handler: resolve(presetFixturesDir, "websocket.ts") },
        { route: "/_ws-flag/http", handler: resolve(presetFixturesDir, "http.ts") },
      ],
    },
  });

  it.skipIf(isBun)(
    "maps production error stacks to authored sources without exposing request data",
    async () => {
      expect(existsSync(resolve(ctx.outDir, "server/_app.mjs.map"))).toBe(true);
      const entryPath = resolve(ctx.outDir, "server/index.mjs");
      const entry = await readFile(entryPath, "utf8");
      expect(entry.indexOf("process.setSourceMapsEnabled(true)")).toBeLessThan(
        entry.indexOf('import("./_app.mjs")')
      );
      expect(entry.indexOf("process.setSourceMapsEnabled(true)")).toBeGreaterThanOrEqual(0);
      expect(entry).not.toContain("sourceMappingURL=data:");
      const appPath = resolve(ctx.outDir, "server/_app.mjs");
      const app = await readFile(appPath, "utf8");
      expect(app).toMatch(/\/\/# sourceMappingURL=_app\.mjs\.map\s*$/);
      expect((await stat(`${appPath}.map`)).size).toBeGreaterThan(0);
      const sourceMap = JSON.parse(await readFile(`${appPath}.map`, "utf8"));
      expect(sourceMap.file).toBe("_app.mjs");
      expect(sourceMap.sourcesContent).toBeUndefined();

      const port = await getRandomPort();
      const child = execa(process.execPath, [resolve(ctx.outDir, "server/index.mjs")], {
        env: {
          NITRO_PORT: String(port),
          NITRO_HOST: "127.0.0.1",
          NODE_OPTIONS: "",
        },
        stdio: process.env.TEST_DEBUG ? "inherit" : "ignore",
        reject: false,
      });
      try {
        await waitForServer(`http://127.0.0.1:${port}/`, child.nodeChildProcess);
        const res = await fetch(`http://127.0.0.1:${port}/errors/stack`, {
          headers: {
            cookie: "sourcemap-secret=do-not-expose",
            "x-sourcemap-request-secret": "do-not-expose",
          },
        });
        const data = await res.json<{ stack: string }>();
        expect(data).toEqual({ stack: expect.any(String) });
        expect(data.stack).toContain("test/fixture/server/routes/errors/stack.ts:3:");
        expect(data.stack).not.toContain("do-not-expose");

        const staticRes = await fetch(`http://127.0.0.1:${port}/_sourcemap-static`);
        const staticData = await staticRes.json<{ stack: string }>();
        expect(staticData.stack).toContain("test/presets/fixtures/source-map-static.ts:2:");
      } finally {
        child.kill("SIGKILL");
      }
    },
    40_000
  );

  it("passes server entry options to srvx", async ({ skip }) => {
    skip(isBun);
    const port = await getRandomPort();
    const child = execa(process.execPath, [resolve(ctx.outDir, "server/index.mjs")], {
      env: { NITRO_PORT: String(port), NITRO_HOST: "127.0.0.1" },
      stdio: process.env.TEST_DEBUG ? "inherit" : "ignore",
      reject: false,
    });
    try {
      await waitForServer(`http://127.0.0.1:${port}/`, child.nodeChildProcess);
      const res = await fetch(`http://127.0.0.1:${port}/srvx-middleware`);
      expect(await res.text()).not.toBe("server entry middleware works!");
      expect(res.headers.get("x-srvx-plugin")).toBeNull();
      const large = await fetch(`http://127.0.0.1:${port}/api/body-size`, {
        method: "POST",
        body: "x".repeat(128 * 1024),
      });
      expect(large.status).toBe(413);
    } finally {
      child.kill("SIGKILL");
    }
  }, 40_000);

  // #3925: browsers fail the handshake unless the server accepts one of the offered subprotocols
  it.skipIf(isBun || typeof WebSocket !== "function")(
    "negotiates WebSocket subprotocols",
    async () => {
      const port = await getRandomPort();
      const child = execa(process.execPath, [resolve(ctx.outDir, "server/index.mjs")], {
        env: { NITRO_PORT: String(port), NITRO_HOST: "127.0.0.1" },
        stdio: process.env.TEST_DEBUG ? "inherit" : "ignore",
        reject: false,
      });
      try {
        await waitForServer(`http://127.0.0.1:${port}/`, child.nodeChildProcess);
        await expect(
          negotiateProtocol(`ws://127.0.0.1:${port}/_ws-protocol`, ["graphql-transport-ws"])
        ).resolves.toBe("graphql-transport-ws");
        // No subprotocol is accepted unless a handler opts in
        await expect(
          negotiateProtocol(`ws://127.0.0.1:${port}/_ws`, ["graphql-transport-ws"])
        ).rejects.toThrow("WebSocket handshake failed");
      } finally {
        child.kill("SIGKILL");
      }
    },
    40_000
  );

  // #5052: upgrades to routes without WebSocket hooks must be rejected, not opened with no-op hooks
  it.skipIf(isBun)(
    "rejects WebSocket upgrades on routes without WebSocket hooks",
    async () => {
      const port = await getRandomPort();
      const child = execa(process.execPath, [resolve(ctx.outDir, "server/index.mjs")], {
        env: { NITRO_PORT: String(port), NITRO_HOST: "127.0.0.1" },
        stdio: process.env.TEST_DEBUG ? "inherit" : "ignore",
        reject: false,
      });
      try {
        await waitForServer(`http://127.0.0.1:${port}/`, child.nodeChildProcess);
        expect(await upgradeStatus(port, "/_ws")).toBe(101);
        expect(await upgradeStatus(port, "/api/hello")).toBe(200);
        expect(await upgradeStatus(port, "/_does-not-exist")).toBe(404);
        expect(await upgradeStatus(port, "/_ws-denied")).toBe(403);
      } finally {
        child.kill("SIGKILL");
      }
    },
    40_000
  );

  it.skipIf(isBun || typeof WebSocket !== "function")(
    "matches WebSocket routes (`.ws` and `ws: true`) for upgrade requests only",
    async () => {
      const port = await getRandomPort();
      const child = execa(process.execPath, [resolve(ctx.outDir, "server/index.mjs")], {
        env: { NITRO_PORT: String(port), NITRO_HOST: "127.0.0.1" },
        stdio: process.env.TEST_DEBUG ? "inherit" : "ignore",
        reject: false,
      });
      try {
        await waitForServer(`http://127.0.0.1:${port}/`, child.nodeChildProcess);
        await expect(firstMessage(`ws://127.0.0.1:${port}/ws-shared`)).resolves.toBe("ws");
        expect(await fetch(`http://127.0.0.1:${port}/ws-shared`).then((r) => r.text())).toBe(
          "http"
        );
        await expect(firstMessage(`ws://127.0.0.1:${port}/_ws-flag/x`)).resolves.toBe("ready");
        expect((await fetch(`http://127.0.0.1:${port}/_ws-flag/x`)).status).toBe(404);
        // A more specific method-agnostic route does not hide the WebSocket route
        await expect(firstMessage(`ws://127.0.0.1:${port}/_ws-flag/http`)).resolves.toBe("ready");
        expect(await fetch(`http://127.0.0.1:${port}/_ws-flag/http`).then((r) => r.text())).toBe(
          "http"
        );
      } finally {
        child.kill("SIGKILL");
      }
    },
    40_000
  );

  if (!isBun) {
    testCloseHook(ctx, { command: process.execPath, args: (entry) => [entry] });
    testUnixSocket(ctx, { command: process.execPath, args: (entry) => [entry] });
    testListenError(ctx, { command: process.execPath, args: (entry) => [entry] });
  }
});

describe("nitro:preset:node-cluster", async () => {
  const ctx = await setupTest("node-cluster", {
    config: {
      sourcemap: true,
      plugins: [resolve(presetFixturesDir, "source-map-static-plugin.ts")],
      handlers: [
        {
          route: "/_sourcemap-static",
          handler: resolve(presetFixturesDir, "source-map-static-route.ts"),
        },
      ],
    },
  });

  it.skipIf(isWindows || isBun)("maps static worker frames with source maps", async () => {
    const entry = await readFile(resolve(ctx.outDir, "server/index.mjs"), "utf8");
    expect(entry.indexOf("process.setSourceMapsEnabled(true)")).toBe(1);
    expect(entry.indexOf("process.setSourceMapsEnabled(true)")).toBeLessThan(
      entry.indexOf('import("./worker.mjs")')
    );
    const worker = await readFile(resolve(ctx.outDir, "server/worker.mjs"), "utf8");
    expect(worker).toMatch(/\/\/# sourceMappingURL=worker\.mjs\.map\s*$/);
    expect(existsSync(resolve(ctx.outDir, "server/_app.mjs"))).toBe(false);

    const port = await getRandomPort();
    const child = execa(process.execPath, [resolve(ctx.outDir, "server/index.mjs")], {
      env: {
        NITRO_CLUSTER_WORKERS: "1",
        NITRO_PORT: String(port),
        NITRO_HOST: "127.0.0.1",
        NODE_OPTIONS: "",
      },
      stdio: process.env.TEST_DEBUG ? "inherit" : "ignore",
      reject: false,
    });
    try {
      await waitForServer(`http://127.0.0.1:${port}/`, child.nodeChildProcess);
      const res = await fetch(`http://127.0.0.1:${port}/errors/stack`);
      const dynamicStack = await res.json<{ stack: string }>();
      expect(dynamicStack.stack).toContain("test/fixture/server/routes/errors/stack.ts:3:");
      const staticRes = await fetch(`http://127.0.0.1:${port}/_sourcemap-static`);
      const staticStack = await staticRes.json<{ stack: string }>();
      expect(staticStack.stack).toContain("test/presets/fixtures/source-map-static.ts:2:");
    } finally {
      child.kill("SIGTERM");
      await child;
    }
  });

  // Signals sent to the primary (`index.mjs`) must be forwarded to workers, and the
  // primary must exit once every worker has shut down.
  testCloseHook(ctx, {
    command: process.execPath,
    args: (entry) => [entry],
    env: { NITRO_CLUSTER_WORKERS: "2" },
    exitCode: 0,
  });

  it.skipIf(isWindows || isBun)(
    "exits non-zero when all workers exit unexpectedly",
    async () => {
      const port = await getRandomPort();
      const child = execa(process.execPath, [resolve(ctx.outDir, "server/index.mjs")], {
        env: {
          NITRO_CLUSTER_WORKERS: "1",
          NITRO_PORT: String(port),
          NITRO_HOST: "127.0.0.1",
        },
        extendEnv: false,
        reject: false,
      });

      try {
        await waitForServer(`http://127.0.0.1:${port}/`, child.nodeChildProcess);

        // SIGKILL the sole worker (child of the primary) like a crash would.
        const { stdout: workerPids } = await execa("pgrep", [
          "-P",
          String(child.nodeChildProcess.pid),
        ]);
        process.kill(Number.parseInt(workerPids.trim()), "SIGKILL");

        const { exitCode } = await child;
        expect(exitCode).toBe(1);
      } finally {
        child.kill("SIGKILL");
      }
    },
    40_000
  );

  testUnixSocket(ctx, {
    command: process.execPath,
    args: (entry) => [entry],
    env: { NITRO_CLUSTER_WORKERS: "2" },
  });

  testListenError(ctx, {
    command: process.execPath,
    args: (entry) => [entry],
    env: { NITRO_CLUSTER_WORKERS: "2" },
    skip: isBun,
  });
});

// Opens a connection offering `protocols` and resolves with the subprotocol the server accepted.
function negotiateProtocol(url: string, protocols: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocols);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("Timed out waiting for the WebSocket handshake"));
    }, 5000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(ws.protocol);
      ws.close();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("WebSocket handshake failed"));
    });
  });
}

// Sends a WebSocket upgrade request and resolves with the response status (101 when upgraded).
function upgradeStatus(port: number, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path,
      // The server closes the connection after a non-101 response, without `connection: close`
      agent: false,
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-version": "13",
      },
    });
    req.setTimeout(5000, () =>
      req.destroy(new Error("Timed out waiting for the upgrade response"))
    );
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode!);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode!);
    });
    req.on("error", reject);
    req.end();
  });
}

// Opens a connection and resolves with the first message sent by the server.
function firstMessage(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("Timed out waiting for a WebSocket message"));
    }, 5000);
    ws.addEventListener("message", (event) => {
      clearTimeout(timer);
      resolve(String(event.data));
      ws.close();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("WebSocket handshake failed"));
    });
  });
}
