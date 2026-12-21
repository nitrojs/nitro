import type { Nitro, NitroConfig } from "nitro/types";
import type { ServerRequest } from "srvx";
import { type AddressInfo, connect } from "node:net";
import { createHooks } from "hookable";
import { H3 } from "h3";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const { accessDir, createLocalToken, hashSecret, removeGrants, writeGrant } =
  await import("../../src/dev/access/_store.ts");
const { checkNodeRequest, guardFetch } = await import("../../src/dev/access/_server.ts");

/** Terminal output of the dev servers. */
const logs: string[] = [];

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

  it("sends approved clients back to paths of the site only", async () => {
    const back = (value: string) => local(`/_nitro/access?return=${value}`);
    for (const value of [
      "/%09/evil.example/x",
      "/%0A/evil.example",
      "/%0D/evil.example",
      "/%09%5Cevil.example",
      "//evil.example",
      "/%5Cevil.example",
      "https://evil.example",
    ]) {
      const res = await back(value);
      expect(res.status, value).toBe(303);
      expect(res.headers.location, value).toBe("/");
    }
    expect((await back(encodeURIComponent("/some/path?x=1"))).headers.location).toBe(
      "/some/path?x=1"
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
    expect(page.headers["x-dev-access"]).toBe("device");
    expect(page.body).not.toMatch(rootDir);
    expect(page.body).toMatch("This development server is protected");
    // Works without scripts: a form posts to the access route, and returns to the page
    expect(page.body).not.toMatch(/<script|\son\w+=/i);
    expect(page.headers["content-security-policy"]).not.toMatch("script-src");
    expect(page.headers["content-security-policy"]).toMatch("form-action 'self'");
    expect(page.body).toMatch('<form method="post" action="/_nitro/access">');
    expect(page.body).toMatch('name="return" value="/somewhere"');
    // Browsers send `Origin: null` with form posts of a `no-referrer` page
    expect(page.headers["referrer-policy"]).toBe("same-origin");
    expect(page.body).not.toMatch('name="ip"');
    // `?ip` checks the option to approve the address of the client
    const withIP = await foreign("/somewhere?a=1&ip", {
      headers: { "sec-fetch-mode": "navigate" },
    });
    expect(withIP.body).toMatch('name="return" value="/somewhere?a=1"');
    expect(withIP.body).toMatch('<input type="hidden" name="ip" value="1">');
    const quoted = await foreign("/a\"><b>?x='", { headers: { "sec-fetch-mode": "navigate" } });
    expect(quoted.body).not.toMatch(/"><b>|x='/);
    const verify = await postForm(foreign, {
      action: "request",
      return: "/somewhere",
      ip: "1",
    });
    expect(verify.body).toMatch(
      /name="ip" value="1" type="checkbox" checked> Allow any request from 127\.0\.0\.1</
    );
    expect(verify.body).toMatch('autocomplete="one-time-code"');
    expect(verify.body).toMatch('autocapitalize="characters"');
    expect(verify.body).toMatch('name="return" value="/somewhere"');
    expect(verify.body).not.toMatch("inputmode");
    // The route is the only mention of the framework
    expect(page.body.replaceAll("/_nitro/access", "")).not.toMatch(/nitro/i);

    const api = await foreign("/api", { headers: { accept: "application/json" } });
    expect(JSON.parse(api.body)).toMatchObject({ error: "Forbidden" });
    expect(JSON.parse(api.body).hint.join("\n")).toMatch("nitro approve --token");

    // Clients without a browser are told how to get access
    const text = await foreign("/api", { headers: { accept: "*/*", "user-agent": "curl/8.5.0" } });
    expect(text.status).toBe(403);
    expect(text.body).toMatch("Forbidden: This development server is protected.");
    // Loopback cannot be approved as an address: a token instead
    expect(text.body).toMatch(
      "Run `nitro approve --token` in the project of the development server, and send the token in the `x-nitro-dev-token` header."
    );
    if (lanIP) {
      const lan = await send(lanIP, port, "/api", { headers: { accept: "*/*" } });
      expect(lan.body).toMatch(
        `Run \`nitro approve --ip ${lanIP}\` in the project of the development server.\n`
      );
      expect(lan.body.split(lanIP)).toHaveLength(3);
    }
    expect(text.body).toMatch("open http://dev.example/?ip in a browser");
    expect(logs.join("\n")).toMatch("nitro approve --ip 127.0.0.1");
    const badHost = await foreign("/api", { headers: { accept: "*/*", host: "a b<c>" } });
    expect(badHost.body).toMatch("open /?ip in a browser");
  });

  it("lets approved devices in, without passing their credentials on", async () => {
    const cookie = await approveDevice(foreign);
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
    expect(upgrade.headers["x-dev-access"]).toBeUndefined();
    // Node.js hands upgrades to the runner (Bun and Deno proxy them to the worker address)
    if (!("Bun" in globalThis)) {
      expect(lastWorker().upgrades).toHaveLength(upgrades + 1);
      expect(lastWorker().upgrades.at(-1)!.cookie).toBe("theme=dark");
    }

    expect(await removeGrants(accessDir(rootDir))).toBe(1);
    await devServer.access.state.grants.sync();
    expect((await foreign("/api/me", { headers })).status).toBe(403);
  });

  it("only accepts an access code from the browser that requested it", async () => {
    const a = await requestCode(foreign);
    const b = await requestCode(foreign);
    expect((await verifyCode(foreign, b.secret, a.code)).status).toBe(403);
    expect((await verifyCode(foreign, "", a.code)).status).toBe(410);
    expect((await verifyCode(foreign, `${a.secret}x`, a.code)).status).toBe(410);
    expect((await verifyCode(foreign, a.secret, a.code)).status).toBe(303);
    expect((await verifyCode(foreign, b.secret, b.code)).status).toBe(303);
    await removeGrants(accessDir(rootDir));
  });

  it("ends an access request after 5 wrong codes", async () => {
    const { secret, code } = await requestCode(foreign);
    const wrong = "000000";
    for (let remaining = 4; remaining >= 0; remaining--) {
      const res = await verifyCode(foreign, secret, wrong);
      expect(res.status).toBe(403);
      expect(res.body).toMatch(
        remaining ? `${remaining} ${remaining === 1 ? "try" : "tries"} left` : "Request a new one"
      );
      expect(res.body).not.toMatch(code);
    }
    expect((await verifyCode(foreign, secret, code)).status).toBe(410);
  });

  it("refuses access calls without a short form body, without waiting for it", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({
        host: "127.0.0.1",
        port,
        path: "/_nitro/access",
        method: "POST",
        headers: { host: "dev.example", "content-type": "application/x-www-form-urlencoded" },
      });
      req.setTimeout(2000, () => req.destroy(new Error("no answer")));
      req.on("error", reject);
      req.on("response", (res) => {
        resolve(res.statusCode!);
        req.destroy();
      });
      // Chunked, never ended
      req.write("action=request&x=".padEnd(1024, "x"));
    });
    expect(status).toBe(403);
    const form = { "content-type": "application/x-www-form-urlencoded" };
    for (const [headers, body] of [
      [form, `action=request&x=${"x".repeat(5000)}`],
      [{ "content-type": "application/json" }, "action=request"],
      [form, "action=other"],
      [{ ...form, origin: "https://site.example" }, "action=request"],
    ] as const) {
      const res = await foreign("/_nitro/access", { method: "POST", headers, body });
      expect(res.status, body.slice(0, 20)).toBe(403);
    }
  });

  it("gives no access to readers of the access directory", async () => {
    const cookie = await approveDevice(foreign);
    const dir = accessDir(rootDir);
    const token = crypto.randomUUID();
    await writeGrant(dir, { kind: "token", hash: hashSecret(token), expires: Date.now() + 60_000 });
    const local = await createLocalToken(accessDir(rootDir));
    expect((await foreign("/api", { headers: { cookie } })).status).toBe(200);
    expect((await foreign("/_vfs", { headers: { "x-nitro-dev-token": local.token } })).status).toBe(
      200
    );

    const values = new Set<string>();
    for (const name of readdirSync(dir)) {
      values.add(name);
      values.add(name.replace(/^\w+-|\.json$/g, ""));
      const text = readFileSync(join(dir, name), "utf8");
      values.add(text);
      for (const value of Object.values(JSON.parse(text))) {
        values.add(String(value));
      }
    }
    for (const log of logs) {
      expect(log).not.toMatch(cookie.split("=")[1]!);
    }
    const { cookieName } = devServer.access.state;
    for (const value of values) {
      for (const headers of [
        { cookie: `${cookieName}=${value}` },
        { "x-nitro-dev-token": value },
      ] as Record<string, string>[]) {
        expect((await foreign("/api", { headers })).status, JSON.stringify(headers)).toBe(403);
        expect((await foreign("/_vfs", { headers })).status).toBe(403);
      }
    }
    await local.release();
    expect((await foreign("/_vfs", { headers: { "x-nitro-dev-token": local.token } })).status).toBe(
      403
    );
    await removeGrants(dir);
  });

  it.runIf(lanIP)("approves the other apps of a device when asked", async () => {
    const lan: Remote = (path, opts = {}) => send(lanIP!, port, path, opts);
    const { secret, code } = await requestCode(lan);
    const res = await verifyCode(lan, secret, code, true);
    expect(res.status).toBe(303);
    expect((await lan("/api")).status).toBe(200);
    await removeGrants(accessDir(rootDir));
    await devServer.access.state.grants.sync();
    expect((await lan("/api")).status).toBe(403);
  });

  it.runIf(lanIP)("approves nothing when the IP approval cannot be written", async () => {
    const lan: Remote = (path, opts = {}) => send(lanIP!, port, path, opts);
    const { grants } = devServer.access.state;
    const add = grants.add.bind(grants);
    const spy = vi
      .spyOn(grants, "add")
      .mockImplementation((kind, ip) =>
        kind === "ip" ? Promise.reject(new Error("EACCES")) : add(kind, ip)
      );
    try {
      const { secret, code } = await requestCode(lan);
      const res = await verifyCode(lan, secret, code, true);
      expect(res.status).toBe(503);
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(res.body).toMatch("cannot save approvals");
      expect(logs.at(-1)).toMatch("Cannot approve");
      expect(readdirSync(accessDir(rootDir)).filter((name) => !name.startsWith("."))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("approves the browser only when the IP address cannot be approved", async () => {
    // Loopback: every tunnel of the machine connects from it
    const { secret, code } = await requestCode(foreign);
    const res = await verifyCode(foreign, secret, code, true);
    expect(res.status).toBe(200);
    expect(res.body).toMatch("Other requests from this address are not");
    expect(res.body).toMatch('<a class="button" href="/">Continue</a>');
    expect(res.headers["set-cookie"]![0]).toMatch(/^dev_session_/);
    expect((await foreign("/api")).status).toBe(403);
    await removeGrants(accessDir(rootDir));
  });

  it("trusts `nitro fetch` with its local token", async () => {
    const { token, release } = await createLocalToken(accessDir(rootDir));
    const res = await foreign("/_vfs", { headers: { "x-nitro-dev-token": token } });
    expect(res.status).toBe(200);
    expect((await foreign("/_vfs", { headers: { "x-nitro-dev-token": "wrong" } })).status).toBe(
      403
    );
    await release();
    expect((await foreign("/_vfs", { headers: { "x-nitro-dev-token": token } })).status).toBe(403);
  });

  it("sends the worker secret with every request", () => {
    const secret = lastWorker().secret;
    for (const req of lastWorker().requests) {
      expect(req.headers.get("x-nitro-worker-secret")).toBe(secret);
    }
  });

  it("keeps serving when clients close connections during the access check", async () => {
    const { token, release } = await createLocalToken(accessDir(rootDir));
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
    await release();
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
      expect(res.headers["x-dev-access"]).toBe("error");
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
    ["accessControl: false", { accessControl: false }, 200],
    ["authorize: true", { accessControl: { authorize: () => true } }, 200],
    ["authorize: false", { accessControl: { authorize: () => false } }, 403],
    [
      "authorize: Response",
      { accessControl: { authorize: () => new Response("", { status: 401 }) } },
      401,
    ],
    ["authorize throws", { accessControl: { authorize: throws } }, 403],
    ["trustedHosts", { accessControl: { trustedHosts: ["dev.example"] } }, 200, 200],
  ])("%s", async (_, devServerOptions, status, vfsStatus = 403) => {
    await withServer(devServerOptions, async (port) => {
      const headers = { host: "dev.example" };
      expect((await send("127.0.0.1", port, "/api", { headers })).status).toBe(status);
      expect((await send("127.0.0.1", port, "/_vfs", { headers })).status).toBe(vfsStatus);
    });
  });

  it("passes the client request to authorize", async () => {
    // Read during the request: Bun only knows the address until it ends
    let ip: string | undefined;
    const authorize = vi.fn((req: ServerRequest) => {
      ip = req.ip;
      return true;
    });
    await withServer({ accessControl: { authorize } }, async (port) => {
      const headers = { host: "dev.example", "x-forwarded-for": "203.0.113.1" };
      expect((await send("127.0.0.1", port, "/api", { headers })).status).toBe(200);
    });
    expect(authorize).toHaveBeenCalledOnce();
    const [req, ...rest] = authorize.mock.calls[0]!;
    expect(rest).toEqual([]);
    expect(ip).toBe("127.0.0.1");
    expect(req.headers.get("host")).toBe("dev.example");
  });

  it.runIf(lanIP)("trustedIPs", async () => {
    await withServer({ accessControl: { trustedIPs: [`${lanIP}/32`] } }, async (port) => {
      expect((await send(lanIP!, port, "/api")).status).toBe(200);
      // For requests to the IP address, not to a name (which any site can point there)
      expect((await send(lanIP!, port, "/api", { headers: { host: "dev.example" } })).status).toBe(
        403
      );
      expect((await send(lanIP!, port, "/_vfs")).status).toBe(403);
    });
  });

  // An approval that is not written could not be revoked with `nitro approve --reset`
  it("approves no browser when the approval cannot be written", async () => {
    await withServer(
      {},
      async (port) => {
        const remote: Remote = (path, opts = {}) =>
          send("127.0.0.1", port, path, {
            ...opts,
            headers: { host: "dev.example", ...opts.headers },
          });
        const { secret, code } = await requestCode(remote);
        const res = await verifyCode(remote, secret, code);
        expect(res.status).toBe(503);
        expect(res.headers["set-cookie"]).toBeUndefined();
        expect(res.body).toMatch("cannot save approvals");
        expect(logs.at(-1)).toMatch("Cannot approve");
      },
      (rootDir) => writeFileSync(join(rootDir, "node_modules"), "")
    );
  });

  it.each([
    ["rings the terminal for access requests", {}, true],
    ["does not ring the terminal with notify: false", { notify: false }, false],
  ])("%s", async (_, accessControl, rings) => {
    const stderr = process.stderr as { isTTY?: boolean };
    const { isTTY } = stderr;
    const term = process.env.TERM;
    stderr.isTTY = true;
    process.env.TERM = "xterm";
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    let rang: boolean;
    try {
      await withServer({ accessControl }, async (port) => {
        const remote: Remote = (path, opts = {}) =>
          send("127.0.0.1", port, path, {
            ...opts,
            headers: { host: "dev.example", ...opts.headers },
          });
        await requestCode(remote);
      });
    } finally {
      rang = write.mock.calls.some(([data]) => String(data).includes("\u0007"));
      write.mockRestore();
      stderr.isTTY = isTTY;
      if (term === undefined) {
        delete process.env.TERM;
      } else {
        process.env.TERM = term;
      }
    }
    expect(rang).toBe(rings);
  });

  it("pauses access codes after too many wrong codes, from any client", async () => {
    await withServer({}, async (port) => {
      const remote: Remote = (path, opts = {}) =>
        send("127.0.0.1", port, path, {
          ...opts,
          headers: { host: "dev.example", ...opts.headers },
        });
      const statuses: number[] = [];
      // Requests end after 5 wrong codes: new requests keep counting
      for (let round = 0; round < 2; round++) {
        const requests = await Promise.all([1, 2, 3].map(() => requestCode(remote)));
        const tries = requests.flatMap(({ secret, code }) =>
          Array.from({ length: 5 }, () => verifyCode(remote, secret, "000000"))
        );
        statuses.push(...(await Promise.all(tries)).map((res) => res.status));
      }
      expect(statuses.filter((status) => status === 403)).toHaveLength(30);
      const refused = await remote("/_nitro/access", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "action=request",
      });
      expect(refused.status).toBe(429);
      expect(logs.at(-1)).toMatch("Access codes are paused");
    });
  });

  it("protects embedded requests when the framework opts in", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "nitro-dev-access-opts-"));
    const nitro = createNitro(rootDir, { devServer: { accessControl: true } });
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

describe("dev access: connections of approved clients", () => {
  // Closers of the connections that are tracked until their grant is revoked
  function trackingAccess() {
    const open = new Set<() => void>();
    const grant = { kind: "token", hash: hashSecret("t"), expires: Date.now() + 60_000 };
    const access = {
      check: async () => ({ grant }),
      state: {
        grants: {
          track: (_: unknown, close: () => void) => {
            open.add(close);
            return () => open.delete(close);
          },
        },
      },
    } as unknown as Parameters<typeof guardFetch>[0];
    return { access, open };
  }

  it("are not tracked when closed during the access check", async () => {
    const { access, open } = trackingAccess();
    let checked!: () => void;
    const done = new Promise<void>((resolve) => (checked = resolve));
    const server = createServer(async (req, res) => {
      if (!req.socket.destroyed) {
        await new Promise((resolve) => req.socket.once("close", resolve));
      }
      await checkNodeRequest(access, req, res, "listener");
      checked();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      await resetDuringRequest("127.0.0.1", port, 0, { upgrade: false, headers: {} });
      await done;
      expect(open.size).toBe(0);
    } finally {
      server.close();
    }
  });

  it.each<[string, (body: ReadableStream<Uint8Array>) => Promise<unknown>, ReadableStream]>([
    [
      "read to the end",
      (body) => new Response(body).text(),
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("ok"));
          controller.close();
        },
      }),
    ],
    [
      "cancelled",
      async (body) => {
        const reader = body.getReader();
        await reader.read();
        await reader.cancel();
      },
      new ReadableStream({ pull: (controller) => controller.enqueue(new Uint8Array(1)) }),
    ],
    [
      "failed",
      (body) => new Response(body).text().catch(() => {}),
      new ReadableStream({ pull: (controller) => controller.error(new Error("source")) }),
    ],
  ])("are untracked once their response body is %s", async (_, consume, source) => {
    const { access, open } = trackingAccess();
    const res = await guardFetch(
      access,
      new Request("http://dev.example/") as any,
      "listener",
      () => new Response(source)
    );
    expect(open.size).toBe(1);
    await consume(res.body!);
    expect(open.size).toBe(0);
  });

  it("end response bodies when their grant is revoked", async () => {
    const { access, open } = trackingAccess();
    const res = await guardFetch(
      access,
      new Request("http://dev.example/") as any,
      "listener",
      () => new Response(new ReadableStream({ pull: () => new Promise(() => {}) }))
    );
    const text = res.text();
    for (const close of open) {
      close();
    }
    await expect(text).rejects.toThrow("Access revoked");
  });
});

// #region Helpers

async function withServer(
  devServerOptions: NitroConfig["devServer"],
  run: (port: number) => Promise<void>,
  setup?: (rootDir: string) => void
) {
  const rootDir = mkdtempSync(join(tmpdir(), "nitro-dev-access-opts-"));
  setup?.(rootDir);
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

type Remote = (path: string, opts?: RequestOptions) => Promise<SentResponse>;

interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  upgrade?: boolean;
  body?: string;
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
    req.end(opts.body);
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

/** Request access as a browser: the code is only shown in the terminal of the dev server. */
async function requestCode(remote: Remote) {
  const res = await postForm(remote, { action: "request" });
  expect(res.status).toBe(200);
  const secret = res.body.match(/name="secret" value="([\w-]+)"/)![1]!;
  const line = logs.filter((log) => log.startsWith("Access code for")).at(-1)!;
  const code = line.match(/│ {3}([A-Z2-9]{4}) {3}│/)![1]!;
  expect(res.body).not.toMatch(code);
  expect(JSON.stringify(res.headers)).not.toMatch(code);
  return { secret, code };
}

function verifyCode(remote: Remote, secret: string, code: string, ip = false) {
  return postForm(remote, { action: "verify", secret, code, ...(ip ? { ip: "1" } : {}) });
}

function postForm(remote: Remote, fields: Record<string, string>) {
  return remote("/_nitro/access", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
}

async function approveDevice(remote: Remote) {
  const { secret, code } = await requestCode(remote);
  const approved = await verifyCode(
    remote,
    secret,
    ` ${code.slice(0, 2)} ${code.slice(2)}`.toLowerCase()
  );
  expect(approved.status).toBe(303);
  expect(approved.headers.location).toBe("/");
  const setCookie = approved.headers["set-cookie"]![0]!;
  expect(setCookie).toMatch(/HttpOnly/);
  expect(setCookie).toMatch(/SameSite=Lax/);
  expect(setCookie).not.toMatch(/nitro/i);
  // A code is used once
  expect((await verifyCode(remote, secret, code)).status).toBe(410);
  return setCookie.split(";")[0]!;
}

function createNitro(rootDir: string, options: Partial<NitroConfig> = {}): Nitro {
  return {
    logger: { info: (message: string) => logs.push(message), warn() {}, error() {} },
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
