import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { describe, expect, it } from "vitest";
import type { Nitro, NitroEventHandler, PublicAssetDir } from "nitro/types";

import { initNitroRouting, Router } from "../../src/routing.ts";

type Match = { data: unknown; params?: Record<string, string> } | undefined;

function compile(baseURL: string, routes: { route: string; data: unknown }[]) {
  const router = new Router<unknown>(baseURL);
  router._update(
    routes.map((r) => ({ ...r, method: "" })),
    { merge: true }
  );
  const code = router.compileToString({ serialize: (data) => JSON.stringify(data) });
  return new Function(`return ${code}`)() as (method: string, path: string) => Match;
}

describe("Router.compileToString", () => {
  it("resolves a single catch-all route relative to baseURL", () => {
    const findRoute = compile("/foo/", [{ route: "/**", data: "catchall" }]);

    expect(findRoute("GET", "/")).toBeUndefined();
    expect(findRoute("GET", "/foobar")).toBeUndefined();
    expect(findRoute("GET", "/foo")).toMatchObject({ params: {} });
    expect(findRoute("GET", "/foo/")).toMatchObject({ params: {} });
    expect(findRoute("GET", "/foo/bar/baz")).toMatchObject({ params: { 0: "bar/baz" } });
  });

  it.each(["", "/foo/"])("matches rou3 for a catch-all route (baseURL: %j)", (baseURL) => {
    const fastPath = compile(baseURL, [{ route: "/**", data: "catchall" }]);
    const rou3 = compile(baseURL, [
      { route: "/**", data: "catchall" },
      { route: "/other", data: "other" },
    ]);

    for (const path of ["/", "/foo", "/foo/", "/foo/bar", "/foo/bar/", "/foo/bar/baz", "/foobar"]) {
      expect(fastPath("GET", path), path).toEqual(rou3("GET", path));
    }
  });

  it("merges multiple catch-all handlers with a baseURL", () => {
    const findRoute = compile("/foo/", [
      { route: "/**", data: "a" },
      { route: "/**", data: "b" },
      { route: "/other", data: "other" },
    ]);

    expect(findRoute("GET", "/foo/bar")?.data).toEqual(["a", "b"]);
  });
});

describe("Router headFromGet", () => {
  type R = { route: string; method: string; data: string; head?: boolean };

  function createRouter(routes: R[]) {
    const router = new Router<string>("");
    router._update(routes, { headFromGet: true });
    const code = router.compileToString({ serialize: (data) => JSON.stringify(data) });
    const compiled = new Function(`return ${code}`)() as (method: string, path: string) => Match;
    return { router, compiled };
  }

  function expectHeadMatch(routes: R[], path: string, expected: string | undefined) {
    const { router, compiled } = createRouter(routes);
    expect(router.match("HEAD", path), path).toBe(expected);
    expect(compiled("HEAD", path)?.data, path).toBe(expected);
  }

  it("matches `HEAD` requests with `GET` routes", () => {
    expectHeadMatch([{ route: "/a", method: "GET", data: "get" }], "/a", "get");
    expectHeadMatch([{ route: "/a/:id", method: "get", data: "get" }], "/a/1", "get");
  });

  it("prefers a `GET` route over a method-agnostic catch-all", () => {
    const routes = [
      { route: "/**", method: "", data: "catchall" },
      { route: "/a", method: "GET", data: "get" },
    ];
    expectHeadMatch(routes, "/a", "get");
    expectHeadMatch(routes, "/b", "catchall");
  });

  it("prefers a `HEAD` route with the same pattern", () => {
    const routes = [
      { route: "/a", method: "GET", data: "get" },
      { route: "/a", method: "HEAD", data: "head" },
    ];
    expectHeadMatch(routes, "/a", "head");
    expectHeadMatch([...routes].reverse(), "/a", "head");
  });

  it("prefers the most specific route", () => {
    const routes = [
      { route: "/a/**", method: "HEAD", data: "head" },
      { route: "/a/:id", method: "GET", data: "get" },
    ];
    expectHeadMatch(routes, "/a/1", "get");
    expectHeadMatch(routes, "/a/1/2", "head");
  });

  it("does not match `HEAD` requests with `head: false` routes", () => {
    expectHeadMatch([{ route: "/a", method: "GET", data: "get", head: false }], "/a", undefined);
    expectHeadMatch(
      [
        { route: "/**", method: "", data: "catchall" },
        { route: "/a", method: "GET", data: "get", head: false },
      ],
      "/a",
      "catchall"
    );
  });

  it("follows the first `GET` route of a pattern", () => {
    expectHeadMatch(
      [
        { route: "/a", method: "GET", data: "first", head: false },
        { route: "/a", method: "GET", data: "second" },
      ],
      "/a",
      undefined
    );
    expectHeadMatch(
      [
        { route: "/a", method: "GET", data: "first" },
        { route: "/a", method: "GET", data: "second", head: false },
      ],
      "/a",
      "first"
    );
  });

  it("keeps the registered routes as is", () => {
    const routes = [{ route: "/a", method: "GET", data: "get" }];
    expect(createRouter(routes).router.routes).toEqual(routes);
  });

  it("does not add `HEAD` copies without the option", () => {
    const router = new Router<string>("");
    router._update([{ route: "/a", method: "GET", data: "get" }]);
    expect(router.match("HEAD", "/a")).toBeUndefined();
  });
});

describe("initNitroRouting", () => {
  function createNitro(
    handlers: NitroEventHandler[],
    options?: {
      routes?: Record<string, string | Omit<NitroEventHandler, "route">>;
      scannedHandlers?: NitroEventHandler[];
      dev?: boolean;
      serveStatic?: Nitro["options"]["serveStatic"];
      publicAssets?: PublicAssetDir[];
      publicDir?: string;
      warnings?: string[];
    }
  ) {
    const nitro = {
      options: {
        dev: options?.dev ?? false,
        preset: "node-server",
        baseURL: "/",
        routeRules: {},
        routes: options?.routes ?? {},
        handlers,
        serveStatic: options?.serveStatic ?? false,
        publicAssets: options?.publicAssets ?? [],
        output: {
          publicDir: options?.publicDir ?? "/non-existent-public-dir",
        },
      },
      scannedHandlers: options?.scannedHandlers ?? [],
      logger: {
        warn: (message: string) => options?.warnings?.push(message),
      },
    } as unknown as Nitro;
    initNitroRouting(nitro);
    nitro.routing.sync();
    return nitro;
  }

  it("keeps the first handler when a pattern and method are registered twice", () => {
    const nitro = createNitro([{ route: "/same", handler: "./handlers/same.ts" }], {
      routes: { "/same": "./routes/config.ts" },
      scannedHandlers: [{ route: "/same", handler: "./routes/scanned.ts" }],
    });
    expect(nitro.routing.routes.routes.map((r) => (r.data as NitroEventHandler).handler)).toEqual([
      "./routes/config.ts",
    ]);
  });

  it("keeps handlers for the same pattern with different methods", () => {
    const nitro = createNitro([{ route: "/same", method: "GET", handler: "./handlers/get.ts" }], {
      routes: {
        "/same": { handler: "./routes/post.ts", method: "POST" },
      },
    });
    expect(
      nitro.routing.routes.routes.map((r) => (r.data as NitroEventHandler).handler).sort()
    ).toEqual(["./handlers/get.ts", "./routes/post.ts"]);
  });

  it("keeps an HTTP and a WebSocket handler on the same path", () => {
    const nitro = createNitro([{ route: "/chat", ws: true, handler: "./handlers/chat-ws.ts" }], {
      routes: { "/chat": "./routes/chat.ts" },
    });
    expect(nitro.routing.routes.routes.map((r) => (r.data as NitroEventHandler).handler)).toEqual([
      "./routes/chat.ts",
    ]);
    expect(
      nitro.routing.webSocketRoutes.routes.map((r) => (r.data as NitroEventHandler).handler)
    ).toEqual(["./handlers/chat-ws.ts"]);
  });

  it("warns in dev when a filesystem route is shadowed by a config route", () => {
    const warnings: string[] = [];
    const nitro = createNitro([], {
      dev: true,
      warnings,
      routes: { "/same": "./routes/config.ts" },
      scannedHandlers: [{ route: "/same", handler: "./routes/scanned.ts" }],
    });
    nitro.routing.sync();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("./routes/scanned.ts");
    expect(warnings[0]).toContain("./routes/config.ts");
  });

  it("does not warn outside dev", () => {
    const warnings: string[] = [];
    createNitro([], {
      warnings,
      routes: { "/same": "./routes/config.ts" },
      scannedHandlers: [{ route: "/same", handler: "./routes/scanned.ts" }],
    });
    expect(warnings).toHaveLength(0);
  });

  it("matches `HEAD` requests with `GET` routes unless `head: false`", () => {
    const nitro = createNitro([
      { route: "/a", method: "GET", handler: "./a.ts" },
      { route: "/b", method: "GET", handler: "./b.ts", head: false },
    ]);
    expect(nitro.routing.routes.match("HEAD", "/a")).toMatchObject({ handler: "./a.ts" });
    expect(nitro.routing.routes.match("HEAD", "/b")).toBeUndefined();
    expect(nitro.routing.routes.routes.map((r) => r.method)).toEqual(["GET", "GET"]);
  });

  it("runs `GET` middleware for `HEAD` requests unless `head: false`", () => {
    const nitro = createNitro([
      { route: "/a", method: "GET", handler: "./a.ts", middleware: true },
      { route: "/a", method: "GET", handler: "./b.ts", middleware: true, head: false },
    ]);
    const handlers = (method: string) =>
      nitro.routing.routedMiddleware.matchAll(method, "/a").map((h) => h.handler);
    expect(handlers("GET")).toEqual(["./a.ts", "./b.ts"]);
    expect(handlers("HEAD")).toEqual(["./a.ts"]);
  });

  it("`hasRoute` matches explicit routes, not root catch-alls", () => {
    const nitro = createNitro([
      { route: "/api/items", method: "GET", handler: "./items.ts" },
      { route: "/api/photos/**", handler: "./photos.ts" },
      { route: "/b", method: "GET", handler: "./b.ts", head: false },
      { route: "/**", handler: "./renderer.ts" },
      { route: "/:slug(.*)", handler: "./slug.ts" },
    ]);
    const { hasRoute } = nitro.routing;
    expect(hasRoute("GET", "/api/items?x=1")).toBe(true);
    expect(hasRoute("get", "/api/items")).toBe(true);
    expect(hasRoute("HEAD", "/api/items")).toBe(true);
    expect(hasRoute("POST", "/api/items")).toBe(false);
    expect(hasRoute("GET", "/api/photos/a/b")).toBe(true);
    expect(hasRoute("HEAD", "/b")).toBe(true);
    expect(hasRoute("GET", "/")).toBe(false);
    expect(hasRoute("GET", "/some/page")).toBe(false);
  });

  it("`hasRoute` defers to the dev server matcher", () => {
    const nitro = createNitro([{ route: "/api/items", handler: "./items.ts" }]);
    nitro._devHasRoute = (_method, url) => url === "/_dev";
    expect(nitro.routing.hasRoute("GET", "/_dev")).toBe(true);
    expect(nitro.routing.hasRoute("GET", "/api/items")).toBe(false);
  });

  it("skips the static middleware in production when there are no public assets", async () => {
    const publicDir = await mkdtemp(join(tmpdir(), "nitro-empty-public-"));
    try {
      await mkdir(join(publicDir, "nested"), { recursive: true });
      const missingDir = createNitro([], { serveStatic: true });
      expect(missingDir.routing.globalMiddleware).toEqual([]);

      const emptyDir = createNitro([], { serveStatic: true, publicDir });
      expect(emptyDir.routing.globalMiddleware).toEqual([]);
    } finally {
      await rm(publicDir, { recursive: true, force: true });
    }
  });

  it("registers the static middleware when public files, prefixed asset dirs, or dev mode exist", async () => {
    const publicDir = await mkdtemp(join(tmpdir(), "nitro-public-"));
    try {
      const nitro = createNitro([], { serveStatic: true, publicDir });
      expect(nitro.routing.globalMiddleware).toEqual([]);

      await mkdir(join(publicDir, "prerendered"), { recursive: true });
      await writeFile(join(publicDir, "prerendered/index.html"), "<h1>hi</h1>");
      nitro.routing.sync();
      expect(nitro.routing.globalMiddleware).toMatchObject([
        { route: "/**", handler: expect.stringContaining("internal/static") },
      ]);
    } finally {
      await rm(publicDir, { recursive: true, force: true });
    }

    const withPrefixed = createNitro([], {
      serveStatic: true,
      publicAssets: [{ dir: "/assets", baseURL: "/_build", maxAge: 31536000, fallthrough: false }],
    });
    expect(withPrefixed.routing.globalMiddleware).toMatchObject([
      { route: "/**", handler: expect.stringContaining("internal/static") },
    ]);

    const inDev = createNitro([], { dev: true, serveStatic: true });
    expect(inDev.routing.globalMiddleware).toMatchObject([
      { route: "/**", handler: expect.stringContaining("internal/static") },
    ]);
  });
});
