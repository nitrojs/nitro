import type { Nitro, NitroConfig } from "nitro/types";
import { type AddressInfo, connect } from "node:net";
import { createHooks } from "hookable";
import { H3 } from "h3";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, createServer, request as httpRequest } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "pathe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const workers = vi.hoisted(() => [] as FakeWorker[]);

vi.mock("env-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("env-runner")>()),
  loadRunner: async () => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  },
}));

vi.mock("../../src/build/info.ts", () => ({
  writeDevBuildInfo: async () => {},
}));

const { createDevServer } = await import("../../src/dev/server.ts");
type NitroDevApp = import("../../src/dev/app.ts").NitroDevApp;
const { sendApproveCommand } = await import("../../src/dev/access/_inbox.ts");

const lanIP = Object.values(networkInterfaces())
  .flat()
  .find((i) => i && i.family === "IPv4" && !i.internal)?.address;

describe("dev server access", () => {
  const rootDir = mkdtempSync(join(tmpdir(), "nitro-dev-access-"));
  mkdirSync(join(rootDir, "public"));
  writeFileSync(join(rootDir, "public/asset.txt"), "asset");

  const reached = { handler: 0, proxy: [] as IncomingHttpHeaders[] };
  const proxyTarget = createServer((req, res) => {
    reached.proxy.push(req.headers);
    res.end("proxied");
  });

  // Routes of the dev app, as registered with h3
  const registered: string[] = [];
  let nitro: Nitro;
  // The dev app of the server (`access` is internal)
  let devServer: ReturnType<typeof createDevServer> & NitroDevApp;
  let port: number;

  beforeAll(async () => {
    await new Promise<void>((resolve) => proxyTarget.listen(0, "127.0.0.1", resolve));
    const target = `http://127.0.0.1:${(proxyTarget.address() as AddressInfo).port}`;
    nitro = createNitro(rootDir, {
      devHandlers: [{ route: "/_dev/handler", handler: () => `handler ${++reached.handler}` }],
      publicAssets: [{ dir: join(rootDir, "public"), baseURL: "/", fallthrough: true }],
      devProxy: { "/proxy/**": { target, ws: true } },
    });
    const spies = [vi.spyOn(H3.prototype, "on"), vi.spyOn(H3.prototype, "use")];
    devServer = createDevServer(nitro) as typeof devServer;
    for (const spy of spies) {
      for (const args of spy.mock.calls as unknown[][]) {
        registered.push(...args.filter((arg): arg is string => typeof arg === "string"));
      }
      spy.mockRestore();
    }
    await nitro.hooks.callHook("dev:reload");
    const server = await devServer.listen({ port: 0, hostname: "0.0.0.0" }).ready();
    port = Number(new URL(server.url!).port);
  });

  afterAll(async () => {
    await devServer?.close();
    await new Promise((resolve) => proxyTarget.close(resolve));
    rmSync(rootDir, { recursive: true, force: true });
  });

  const local = (path: string, opts: RequestOptions = {}) =>
    send("127.0.0.1", port, path, { ...opts, headers: { host: "localhost", ...opts.headers } });
  // Loopback peer with the `Host` of a tunnel or another domain name
  const foreign = (path: string, opts: RequestOptions = {}) =>
    send("127.0.0.1", port, path, { ...opts, headers: { host: "dev.example", ...opts.headers } });
  type Remote = (path: string, opts?: RequestOptions) => Promise<SentResponse>;
  const remotes: [string, Remote][] = [["foreign host", foreign]];
  if (lanIP) {
    remotes.push(["LAN address", (path, opts = {}) => send(lanIP, port, path, opts)]);
  }

  it("answers the local machine", async () => {
    expect((await local("/api/hello")).body).toBe("app /api/hello");
    expect((await local("/_dev/handler")).status).toBe(200);
    expect((await local("/asset.txt")).body).toBe("asset");
    expect((await local("/proxy/a")).body).toBe("proxied");
    expect((await local("/_vfs")).status).toBe(200);
  });

  it("runs tasks with POST only", async () => {
    expect((await local("/_nitro/tasks/hello")).status).toBe(405);
    expect((await local("/_nitro/tasks/hello", { method: "POST" })).body).toBe(
      "app /_nitro/tasks/hello"
    );
  });

  it("refuses cross-site requests of the local browser, but not navigations", async () => {
    const crossSite = { origin: "https://site.example", "sec-fetch-site": "cross-site" };
    expect(
      (await local("/api", { headers: { ...crossSite, "sec-fetch-mode": "cors" } })).status
    ).toBe(403);
    expect(
      (await local("/api", { headers: { ...crossSite, "sec-fetch-mode": "navigate" } })).status
    ).toBe(200);
    expect((await local("/_vfs", { headers: crossSite })).status).toBe(403);
  });

  // Invariant: no route of the dev app, nor the worker, answers a client that is not trusted
  it.each(remotes)("only trusted clients reach any dev route (%s)", async (_, remote) => {
    const paths = new Set(["/", "/api/x", "/asset.txt", "/_nitro/tasks", "/_nitro/tasks/x"]);
    for (const route of registered.filter((r) => r.startsWith("/"))) {
      paths.add(route.replace(/\*\*(:\w+)?/g, "x/y").replace(/:\w+\+?/g, "x"));
    }
    expect([...paths]).toEqual(
      expect.arrayContaining(["/_vfs/x/y", "/_dev/handler", "/proxy/x/y"])
    );

    const before = snapshot();
    for (const path of paths) {
      for (const method of ["GET", "POST"]) {
        const res = await remote(path, { method });
        expect(res.status, `${method} ${path}`).toBe(403);
      }
      expect((await remote(path, { headers: { accept: "text/html" } })).status).toBe(403);
      const upgrade = await remote(path, { upgrade: true });
      expect(upgrade.status, `upgrade ${path}`).toBe(403);
    }
    expect(snapshot()).toEqual(before);
  });

  it("shows the access page to devices that are not approved", async () => {
    const page = await foreign("/somewhere", { headers: { "sec-fetch-mode": "navigate" } });
    expect(page.status).toBe(403);
    expect(page.headers["content-type"]).toMatch("text/html");
    expect(page.headers["content-security-policy"]).toMatch("default-src 'none'");
    expect(page.headers["x-nitro-access"]).toBe("device");
    expect(page.body).not.toMatch(rootDir);

    const api = await foreign("/api", { headers: { accept: "application/json" } });
    expect(JSON.parse(api.body)).toMatchObject({ error: "Forbidden" });
  });

  it("lets approved devices in, without passing their credentials on", async () => {
    const cookie = await approveDevice(foreign, nitro);
    const headers = { cookie: `theme=dark; ${cookie}` };
    const res = await foreign("/api/me", { headers });
    expect(res.body).toBe("app /api/me");
    expect(lastWorker().requests.at(-1)?.headers.get("cookie")).toBe("theme=dark");
    expect((await foreign("/_dev/handler", { headers })).status).toBe(200);
    expect((await foreign("/proxy/a", { headers })).body).toBe("proxied");
    expect(reached.proxy.at(-1)?.cookie).toBe("theme=dark");
    // Internal routes stay local-only
    expect((await foreign("/_vfs", { headers })).status).toBe(403);
    expect((await foreign("/_nitro/tasks", { headers })).status).toBe(403);

    const upgrades = lastWorker().upgrades.length;
    const upgrade = await foreign("/_ws", { headers, upgrade: true });
    expect(upgrade.headers["x-nitro-access"]).toBeUndefined();
    // Node.js hands upgrades to the runner (Bun and Deno proxy them to the worker address)
    if (!("Bun" in globalThis)) {
      expect(lastWorker().upgrades).toHaveLength(upgrades + 1);
      expect(lastWorker().upgrades.at(-1)!.cookie).toBe("theme=dark");
    }

    const reset = await sendApproveCommand(devServer.access.state.dir, { action: "reset" });
    expect(reset?.ok).toBe(true);
    expect((await foreign("/api/me", { headers })).status).toBe(403);
  });

  it("trusts `nitro fetch` with its local token", async () => {
    const token = devServer.access.state.localToken;
    const res = await foreign("/_vfs", { headers: { "x-nitro-dev-token": token } });
    expect(res.status).toBe(200);
    expect((await foreign("/_vfs", { headers: { "x-nitro-dev-token": "wrong" } })).status).toBe(
      403
    );
  });

  it("sends the worker secret with every request", () => {
    const secret = lastWorker().secret;
    for (const req of lastWorker().requests) {
      expect(req.headers.get("x-nitro-worker-secret")).toBe(secret);
    }
  });

  it("keeps serving when clients close connections during the access check", async () => {
    const token = devServer.access.state.localToken;
    const clients: { upgrade: boolean; headers: Record<string, string> }[] = [
      { upgrade: true, headers: {} },
      { upgrade: true, headers: { "x-nitro-dev-token": token } },
      { upgrade: false, headers: {} },
    ];
    for (let round = 0; round < 10; round++) {
      await Promise.all(
        clients.flatMap((client) =>
          Array.from({ length: 10 }, (_, i) =>
            resetDuringRequest(lanIP || "127.0.0.1", port, i % 4, client)
          )
        )
      );
    }
    expect((await local("/api/alive")).body).toBe("app /api/alive");
  });

  it("refuses requests when the check fails", async () => {
    const grants = devServer.access.state.grants;
    const find = grants.find;
    grants.find = () => {
      throw new Error("broken");
    };
    try {
      const cookie = `${devServer.access.state.cookieName}=session`;
      const res = await foreign("/api", { headers: { cookie } });
      expect(res.status).toBe(403);
      expect(res.headers["x-nitro-access"]).toBe("error");
    } finally {
      grants.find = find;
    }
  });

  it("leaves embedded requests to the framework, except internal routes", async () => {
    const res = await devServer.fetch(new Request("http://dev.example/api/embedded"));
    expect(await res.text()).toBe("app /api/embedded");
    expect((await devServer.fetch(new Request("http://dev.example/_vfs"))).status).toBe(403);
  });

  function snapshot() {
    return {
      handler: reached.handler,
      proxy: reached.proxy.length,
      requests: lastWorker().requests.length,
      upgrades: lastWorker().upgrades.length,
    };
  }
});

describe("dev server access options", () => {
  const throws = () => {
    throw new Error("x");
  };
  it.each<[string, NitroConfig["devServer"], number, number?]>([
    ["protection: false", { protection: false }, 200],
    ["authorize: true", { protection: { authorize: () => true } }, 200],
    ["authorize: false", { protection: { authorize: () => false } }, 403],
    [
      "authorize: Response",
      { protection: { authorize: () => new Response("", { status: 401 }) } },
      401,
    ],
    ["authorize throws", { protection: { authorize: throws } }, 403],
    ["trustedHosts", { protection: { trustedHosts: ["dev.example"] } }, 200, 200],
  ])("%s", async (_, devServerOptions, status, vfsStatus = 403) => {
    await withServer(devServerOptions, async (port) => {
      const headers = { host: "dev.example" };
      expect((await send("127.0.0.1", port, "/api", { headers })).status).toBe(status);
      expect((await send("127.0.0.1", port, "/_vfs", { headers })).status).toBe(vfsStatus);
    });
  });

  it.runIf(lanIP)("trustedIPs", async () => {
    await withServer({ protection: { trustedIPs: [`${lanIP}/32`] } }, async (port) => {
      expect((await send(lanIP!, port, "/api")).status).toBe(200);
      // For requests to the IP address, not to a name (which any site can point there)
      expect((await send(lanIP!, port, "/api", { headers: { host: "dev.example" } })).status).toBe(
        403
      );
      expect((await send(lanIP!, port, "/_vfs")).status).toBe(403);
    });
  });

  it("protects embedded requests when the framework opts in", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "nitro-dev-access-opts-"));
    const nitro = createNitro(rootDir, { devServer: { protection: true } });
    const devServer = createDevServer(nitro);
    await nitro.hooks.callHook("dev:reload");
    try {
      const res = await devServer.fetch(new Request("http://dev.example/api"));
      expect(res.status).toBe(403);
    } finally {
      await devServer.close();
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

// #region Helpers

async function withServer(
  devServerOptions: NitroConfig["devServer"],
  run: (port: number) => Promise<void>
) {
  const rootDir = mkdtempSync(join(tmpdir(), "nitro-dev-access-opts-"));
  const nitro = createNitro(rootDir, { devServer: devServerOptions });
  const devServer = createDevServer(nitro);
  await nitro.hooks.callHook("dev:reload");
  try {
    const server = await devServer.listen({ port: 0, hostname: "0.0.0.0" }).ready();
    await run(Number(new URL(server.url!).port));
  } finally {
    await devServer.close();
    rmSync(rootDir, { recursive: true, force: true });
  }
}

interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  upgrade?: boolean;
}

interface SentResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function send(host: string, port: number, path: string, opts: RequestOptions = {}) {
  return new Promise<SentResponse>((resolve, reject) => {
    const headers: Record<string, string> = { ...opts.headers };
    if (opts.upgrade) {
      Object.assign(headers, {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-version": "13",
      });
    }
    const req = httpRequest({
      host,
      port,
      path,
      method: opts.method || "GET",
      headers,
      agent: false,
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode!, headers: res.headers, body: "" });
    });
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

/** Send a request and reset the connection after `delay` ms (or once written, with `0`). */
function resetDuringRequest(
  host: string,
  port: number,
  delay: number,
  opts: { upgrade: boolean; headers: Record<string, string> }
) {
  return new Promise<void>((resolve) => {
    const head = [
      "GET /_ws HTTP/1.1",
      "Host: dev.example",
      ...(opts.upgrade
        ? [
            "Connection: Upgrade",
            "Upgrade: websocket",
            "Sec-WebSocket-Version: 13",
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          ]
        : []),
      ...Object.entries(opts.headers).map(([name, value]) => `${name}: ${value}`),
      "",
      "",
    ].join("\r\n");
    const socket = connect(port, host, () => {
      socket.write(head, () => {
        setTimeout(() => {
          socket.resetAndDestroy();
          resolve();
        }, delay);
      });
    });
    socket.on("error", () => resolve());
  });
}

async function approveDevice(
  remote: (path: string, opts?: RequestOptions) => Promise<SentResponse>,
  nitro: Nitro
) {
  const call = (kind: string, headers: Record<string, string> = {}) =>
    remote("/_nitro/access", { method: "POST", headers: { "x-nitro-access": kind, ...headers } });
  const requested = await call("request");
  expect(requested.status).toBe(201);
  const { code, secret } = JSON.parse(requested.body);
  expect((await call("poll", { "x-nitro-access-secret": secret })).status).toBe(202);

  const { resolveStateDir } = await import("../../src/dev/access/_store.ts");
  const result = await sendApproveCommand(resolveStateDir(nitro.options.rootDir), {
    action: "code",
    code: code.toLowerCase(),
  });
  expect(result?.ok).toBe(true);

  const approved = await call("poll", { "x-nitro-access-secret": secret });
  expect(approved.status).toBe(200);
  const setCookie = approved.headers["set-cookie"]![0]!;
  expect(setCookie).toMatch(/HttpOnly/);
  expect(setCookie).toMatch(/SameSite=Lax/);
  // The session is handed out once
  expect((await call("poll", { "x-nitro-access-secret": secret })).status).toBe(404);
  return setCookie.split(";")[0]!;
}

function createNitro(rootDir: string, options: Partial<NitroConfig> = {}): Nitro {
  return {
    logger: { info() {}, warn() {}, error() {} },
    hooks: createHooks(),
    vfs: new Map(),
    options: {
      rootDir,
      buildDir: join(rootDir, ".nitro"),
      baseURL: "/",
      output: { dir: join(rootDir, ".output"), serverDir: "server" },
      devHandlers: [],
      publicAssets: [],
      devProxy: {},
      ...options,
      devServer: { watch: [], devtoolsJson: false, runner: "node-worker", ...options.devServer },
    },
  } as unknown as Nitro;
}

function lastWorker() {
  return workers.at(-1)!;
}

/** A booted worker that echoes the path, and keeps the requests and upgrades it received. */
class FakeWorker {
  ready = true;
  closed = false;
  address = { host: "127.0.0.1", port: 1 };
  secret = `secret-${Math.random()}`;
  requests: { url: string; headers: Headers }[] = [];
  upgrades: IncomingHttpHeaders[] = [];

  fetch = async (input: Request, init?: RequestInit) => {
    this.requests.push({ url: input.url, headers: new Headers(init?.headers ?? input.headers) });
    return new Response(`app ${new URL(input.url).pathname}`);
  };

  upgrade = (context: { node: { req: { headers: IncomingHttpHeaders }; socket: any } }) => {
    this.upgrades.push({ ...context.node.req.headers });
    context.node.socket.end("HTTP/1.1 418 Upgraded\r\nConnection: close\r\n\r\n");
  };

  #listeners = new Set<(message: unknown) => void>();

  // Workers announce their secret when their IPC opens, before they listen
  onMessage(listener: (message: unknown) => void) {
    this.#listeners.add(listener);
    listener({ type: "nitro:worker-secret", secret: this.secret });
  }

  offMessage(listener: (message: unknown) => void) {
    this.#listeners.delete(listener);
  }

  sendMessage(message: any) {
    if (message?.event === "shutdown") {
      queueMicrotask(() => {
        for (const listener of this.#listeners) {
          listener({ event: "exit" });
        }
      });
    }
  }

  async waitForReady() {}

  async close() {
    this.closed = true;
  }
}

// #endregion
