import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Nitro, NitroOptions, NormalizedRouteRules, PrerenderRoute } from "nitro/types";

import {
  generateBuildConfig,
  getPrerenderOverrides,
} from "../../src/presets/vercel/build-config.ts";
import { generateStaticFiles } from "../../src/presets/vercel/build-output.ts";
import type { VercelBuildConfigV3 } from "../../src/presets/vercel/types.ts";

type Route = {
  src?: string;
  dest?: string;
  headers?: Record<string, string>;
  status?: number;
  methods?: string[];
  continue?: boolean;
  handle?: string;
};

const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function buildRoutes(options: Partial<NitroOptions>): Promise<Route[]> {
  const dir = await mkdtemp(join(tmpdir(), "nitro-vercel-build-config-"));
  dirs.push(dir);
  const nitro = {
    _prerenderedRoutes: [],
    options: {
      baseURL: "/",
      static: false,
      framework: { name: "nitro", version: "3.x" },
      experimental: {},
      publicAssets: [],
      output: { dir, serverDir: join(dir, "functions/__server.func") },
      routeRules: {},
      vercel: {},
      ...options,
    },
  } as unknown as Nitro;
  await generateStaticFiles(nitro);
  return JSON.parse(await readFile(join(dir, "config.json"), "utf8")).routes;
}

// Vercel stops at the first matching route that does not `continue`
const firstMatch = (routes: Route[], path: string, method?: string) =>
  routes.find(
    (r) =>
      r.src &&
      !r.continue &&
      (!method || !r.methods || r.methods.includes(method)) &&
      new RegExp(r.src).test(path)
  );

describe("vercel config with a baseURL", () => {
  let routes: Route[];

  beforeAll(async () => {
    routes = await buildRoutes({
      baseURL: "/base/",
      routeRules: {
        "/hdr/**": { headers: { "x-hdr": "1" } },
        "/old/**": { redirect: { to: "/new/**", status: 307 } },
        "/self/**": { redirect: { to: "/base/self/v2/**", status: 307 } },
        "/cdn/**": { proxy: { to: "https://example.com/**" } },
        "/isr/**": { isr: true },
      },
      vercel: {
        functionRules: {
          "/fn/**": { maxDuration: 10 },
          "/fn/special": { maxDuration: 20 },
        },
      },
    } as Partial<NitroOptions>);
  });

  // Route rule keys are relative to the baseURL, as at runtime
  it("prefixes header rules", () => {
    const route = routes.find((r) => r.src && new RegExp(r.src).test("/base/hdr/a"));
    expect(route?.headers).toEqual({ "x-hdr": "1" });
  });

  it("prefixes redirect rules but not their target", () => {
    expect(firstMatch(routes, "/base/old/a/b")).toMatchObject({
      status: 307,
      headers: { Location: "/new/$1" },
    });
  });

  it("does not redirect requests at a redirect target with the baseURL", () => {
    expect(firstMatch(routes, "/base/self/v2/a")?.headers?.Location).toBeUndefined();
    expect(firstMatch(routes, "/base/self/a")?.headers?.Location).toBe("/base/self/v2/$1");
  });

  it("prefixes proxy rules", () => {
    expect(firstMatch(routes, "/base/cdn/a")?.dest).toBe("https://example.com/$1");
  });

  it("prefixes ISR rules", () => {
    expect(firstMatch(routes, "/base/isr/a")?.dest).toBe("/isr/[...]-isr?__isr_route=$__isr_route");
  });

  it("orders functionRules routes from the most specific", () => {
    expect(firstMatch(routes, "/base/fn/special")?.dest).toBe("/fn/special");
    expect(firstMatch(routes, "/base/fn/other")?.dest).toBe("/fn/[...]");
  });
});

// Vercel re-encodes a capture substituted into a query string (`a&b=c` adds a
// param, `a+b` becomes `a b`), unlike h3, so these rules stay in the function.
describe("vercel config with `**` in the query of a target", () => {
  let routes: Route[];

  beforeAll(async () => {
    routes = await buildRoutes({
      routeRules: {
        "/r/**": { redirect: { to: "/landing", status: 307 } },
        "/r/query/**": { redirect: { to: "/q?path=**", status: 301 } },
        "/r/hash/**": { redirect: { to: "/h#**", status: 301 } },
        "/r/path/**": { redirect: { to: "/p/**?keep=1", status: 301 } },
        "/r/proxy/**": { proxy: { to: "https://example.com/search?q=**" } },
      },
    } as Partial<NitroOptions>);
  });

  it("leaves query redirects to the server function", () => {
    const route = firstMatch(routes, "/r/query/a&b=c");
    expect(route?.src).toBeDefined();
    expect(route?.status).toBeUndefined();
    expect(route?.headers).toBeUndefined();
  });

  it("leaves fragment redirects to the server function", () => {
    expect(firstMatch(routes, "/r/hash/a")?.status).toBeUndefined();
  });

  it("leaves query proxies to the server function", () => {
    const route = firstMatch(routes, "/r/proxy/a");
    expect(route?.src).toBeDefined();
    expect(route?.dest).toBeUndefined();
    expect(route?.status).toBeUndefined();
    expect(routes.some((r) => r.dest?.startsWith("https://example.com"))).toBe(false);
  });

  it("keeps redirects with `**` in the path at the CDN", () => {
    expect(firstMatch(routes, "/r/path/a")).toMatchObject({
      status: 301,
      headers: { Location: "/p/$1?keep=1" },
    });
  });

  it("keeps less specific redirects at the CDN", () => {
    expect(firstMatch(routes, "/r/other")).toMatchObject({
      status: 307,
      headers: { Location: "/landing" },
    });
  });
});

describe("vercel config with `redirect: false`", () => {
  let routes: Route[];

  beforeAll(async () => {
    routes = await buildRoutes({
      routeRules: {
        "/foo/**": { redirect: { to: "/x", status: 307 } },
        "/foo/keep": { redirect: false },
        "/foo/keep-all/**": { redirect: false },
        "/foo/keep-hdr": { redirect: false, headers: { "x-keep": "1" } },
        "/account": { redirect: false },
        "/scoped/**": { redirect: false, headers: { "x-scoped": "1" } },
        "/scoped/old": { redirect: { to: "/new", status: 307 } },
        "/scoped/cdn/**": { proxy: { to: "https://example.com/**" } },
        "/café/**": { redirect: { to: "/x", status: 307 } },
        "/café/keep": { redirect: false },
      },
      publicAssets: [{ dir: "/public/scoped/assets", baseURL: "/scoped/assets", maxAge: 3600 }],
    } as Partial<NitroOptions>);
  });

  it("keeps the opted out path from the broader redirect", () => {
    // `/foo/keep` has to be handled by the server, not the `/foo/**` redirect (#4655)
    const keep = firstMatch(routes, "/foo/keep");
    expect(keep).toBeDefined();
    expect(keep!.headers?.Location).toBeUndefined();
  });

  it("keeps opted out paths with headers from the broader redirect", () => {
    expect(firstMatch(routes, "/foo/keep-hdr")?.headers?.Location).toBeUndefined();
  });

  // `routeToRegExp` percent-encodes literals, so patterns are compared as routes
  it("keeps opted out paths with encoded characters from the broader redirect", () => {
    expect(firstMatch(routes, "/caf%C3%A9/keep")?.headers?.Location).toBeUndefined();
    expect(firstMatch(routes, "/caf%C3%A9/other")?.headers?.Location).toBe("/x");
  });

  // A `redirect: false` path must not stop routing before more specific rules (#4655)
  it("keeps more specific rules under an opted out path at the CDN", () => {
    expect(firstMatch(routes, "/scoped/old")).toMatchObject({
      status: 307,
      headers: { Location: "/new" },
    });
    expect(firstMatch(routes, "/scoped/cdn/a")?.dest).toBe("https://example.com/$1");
    const assetStop = routes.findIndex(
      (r) =>
        r.handle === "filesystem" ||
        (r.src && !r.continue && new RegExp(r.src).test("/scoped/assets/app.js"))
    );
    expect(routes[assetStop]).toEqual({ handle: "filesystem" });
    expect(routes.slice(0, assetStop)).toContainEqual(
      expect.objectContaining({ headers: { "cache-control": "public, max-age=3600, immutable" } })
    );
  });

  it("keeps opted out wildcard paths from the broader redirect", () => {
    const keep = firstMatch(routes, "/foo/keep-all/a/b");
    expect(keep).toBeDefined();
    expect(keep!.headers?.Location).toBeUndefined();
  });

  it("still redirects the rest of the broader rule", () => {
    expect(firstMatch(routes, "/foo/other")!.headers?.Location).toBe("/x");
  });

  // A stop route would also skip skew protection and public asset headers
  it("emits no route when no redirect can match", () => {
    expect(firstMatch(routes, "/account")).toEqual({ src: "/(.*)", dest: "/__server" });
  });
});

// h3 skips a redirect when the request is already at its target (#4707)
describe("vercel config with redirects that match their own target", () => {
  let routes: Route[];

  beforeAll(async () => {
    routes = await buildRoutes({
      routeRules: {
        "/**": { redirect: { to: "/x", status: 307 } },
        "/docs/**": { redirect: { to: "/docs/v2/**", status: 302 } },
        "/new/**": { redirect: { to: "/new/**/index.html", status: 302 } },
        "/a/:x": { redirect: { to: "/a/b?ref=1", status: 302 } },
        "/old/**": { redirect: { to: "/**", status: 302 } },
        "/ext/**": { redirect: { to: "https://example.com/ext/**", status: 302 } },
      },
    } as Partial<NitroOptions>);
  });

  const location = (path: string) => firstMatch(routes, path)?.headers?.Location;

  it("does not redirect requests at a catch-all target", () => {
    expect(location("/docs/v2")).toBeUndefined();
    expect(location("/docs/v2/")).toBeUndefined();
    expect(location("/docs/v2/intro")).toBeUndefined();
    expect(location("/docs/intro")).toBe("/docs/v2/$1");
    expect(location("/docs/v20")).toBe("/docs/v2/$1");
  });

  it("does not redirect requests at a target with a suffix", () => {
    expect(location("/new/a/index.html")).toBeUndefined();
    expect(location("/new/a")).toBe("/new/$1/index.html");
  });

  it("does not redirect requests at an exact target", () => {
    expect(location("/a/b")).toBeUndefined();
    expect(location("/a/c")).toBe("/a/b?ref=1");
  });

  it("keeps a less specific redirect from matching requests at the target", () => {
    expect(location("/docs/v2/intro")).toBeUndefined();
    expect(location("/x")).toBeUndefined();
    expect(location("/other")).toBe("/x");
  });

  it("keeps redirects to `/**` or another host", () => {
    expect(location("/old/a")).toBe("/$1");
    expect(location("/ext/a")).toBe("https://example.com/ext/$1");
    expect(location("/ext/ext/a")).toBe("https://example.com/ext/$1");
  });

  it("does not redirect a maintenance page to itself", async () => {
    const routes = await buildRoutes({
      routeRules: { "/**": { redirect: { to: "/maintenance", status: 307 } } },
    } as Partial<NitroOptions>);
    expect(firstMatch(routes, "/maintenance")?.headers?.Location).toBeUndefined();
    expect(firstMatch(routes, "/maintenance/")?.headers?.Location).toBe("/maintenance");
    expect(firstMatch(routes, "/a")?.headers?.Location).toBe("/maintenance");
  });

  it("keeps the headers of a redirect on requests at its target", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "/**": {
          redirect: { to: "/maintenance", status: 307 },
          headers: { "x-robots-tag": "noindex" },
        },
      },
    } as Partial<NitroOptions>);
    const headers = (path: string) =>
      routes.find((r) => r.src && new RegExp(r.src).test(path) && r.headers?.["x-robots-tag"]);
    expect(headers("/maintenance")).toMatchObject({ continue: true });
    expect(firstMatch(routes, "/maintenance")?.headers?.Location).toBeUndefined();
    expect(firstMatch(routes, "/a")?.headers).toEqual({
      Location: "/maintenance",
      "x-robots-tag": "noindex",
    });
  });

  it("leaves a redirect to the server function when its target is method-scoped", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "/**": { redirect: { to: "/x", status: 307 } },
        "GET /g/**": { redirect: { to: "/g/new/**", status: 302 } },
      },
    } as Partial<NitroOptions>);
    const match = (path: string, method: string) => firstMatch(routes, path, method);
    expect(match("/g/new/a", "GET")?.headers?.Location).toBeUndefined();
    expect(match("/g/new/a", "POST")).toMatchObject({ src: expect.any(String) });
    expect(match("/g/new/a", "POST")?.headers?.Location).toBeUndefined();
    expect(match("/g/a", "GET")?.headers?.Location).toBe("/g/new/$1");
  });

  it("keeps redirects of other methods with the same path at the CDN", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "GET /g/**": { redirect: { to: "/g/get/**", status: 302 } },
        "POST /g/**": { redirect: { to: "/g/post/**", status: 307 } },
      },
    } as Partial<NitroOptions>);
    const location = (path: string, method: string) =>
      firstMatch(routes, path, method)?.headers?.Location;
    expect(location("/g/get/a", "GET")).toBeUndefined();
    expect(location("/g/post/a", "GET")).toBe("/g/get/$1");
    expect(location("/g/post/a", "POST")).toBeUndefined();
    expect(location("/g/get/a", "POST")).toBe("/g/post/$1");
  });
});

describe("vercel config with method-scoped rules", () => {
  let routes: Route[];

  beforeAll(async () => {
    routes = await buildRoutes({
      routeRules: {
        "GET /old/**": { redirect: { to: "/new/**", status: 302 } },
        "/old/**": { redirect: { to: "/all", status: 307 } },
        "POST /form": { redirect: { to: "/thanks", status: 303 } },
        "GET /hdr/**": { headers: { "x-get": "1" } },
        "/hdr/**": { headers: { "x-hdr": "1" } },
        "PUT /cdn/**": { proxy: { to: "https://example.com/**" } },
        "/m/**": { redirect: { to: "/x", status: 307 } },
        "GET /m/keep": { redirect: false },
        "GET /g/**": { redirect: { to: "/x", status: 307 } },
        "/g/keep": { redirect: false },
        "POST /p/**": { redirect: { to: "/x", status: 307 } },
        "GET /p/keep": { redirect: false },
        "HEAD /hg": { redirect: { to: "/h", status: 307 } },
        "GET /hg": { redirect: { to: "/g", status: 307 } },
      },
    } as Partial<NitroOptions>);
  });

  const matches = (path: string, method: string) =>
    routes.filter(
      (r) =>
        r.src &&
        !r.continue &&
        (!r.methods || r.methods.includes(method)) &&
        new RegExp(r.src).test(path)
    );

  it("scopes redirects to their methods", () => {
    expect(matches("/old/a", "GET")[0]).toMatchObject({
      methods: ["GET", "HEAD"],
      status: 302,
      headers: { Location: "/new/$1" },
    });
    expect(matches("/old/a", "HEAD")[0]?.headers?.Location).toBe("/new/$1");
    expect(matches("/old/a", "POST")[0]).toMatchObject({
      status: 307,
      headers: { Location: "/all" },
    });
    expect(matches("/form", "POST")[0]).toMatchObject({ methods: ["POST"], status: 303 });
    expect(matches("/form", "GET")[0]?.status).toBeUndefined();
  });

  it("scopes headers to their methods", () => {
    const headerRoutes = routes.filter(
      (r) => r.headers && r.continue && new RegExp(r.src!).test("/hdr/a")
    );
    expect(headerRoutes).toEqual([
      expect.objectContaining({ headers: { "x-hdr": "1" } }),
      expect.objectContaining({ headers: { "x-get": "1" }, methods: ["GET", "HEAD"] }),
    ]);
    expect(headerRoutes[0]!.methods).toBeUndefined();
  });

  it("scopes proxies to their methods", () => {
    expect(matches("/cdn/a", "PUT")[0]).toMatchObject({
      methods: ["PUT"],
      dest: "https://example.com/$1",
    });
    expect(matches("/cdn/a", "GET")[0]?.dest).toBe("/__server");
  });

  it("leaves redirects with a method-scoped opt-out to the server function", () => {
    for (const method of ["GET", "POST"]) {
      for (const path of ["/m/keep", "/m/other"]) {
        expect(matches(path, method)[0]?.headers?.Location).toBeUndefined();
      }
    }
  });

  it("keeps opted out paths from a method-scoped redirect", () => {
    expect(matches("/g/keep", "GET")[0]?.headers?.Location).toBeUndefined();
    expect(matches("/g/other", "GET")[0]?.headers?.Location).toBe("/x");
  });

  it("ignores opt-outs for other methods", () => {
    expect(matches("/p/keep", "POST")[0]?.headers?.Location).toBe("/x");
    expect(matches("/p/keep", "GET")[0]?.headers?.Location).toBeUndefined();
  });

  it("matches a HEAD redirect before a GET one", () => {
    expect(matches("/hg", "HEAD")[0]?.headers?.Location).toBe("/h");
    expect(matches("/hg", "GET")[0]?.headers?.Location).toBe("/g");
  });
});

describe("vercel config with staticNotFound", () => {
  it("uses fallback function by default", async () => {
    const routes = await buildRoutes({});
    expect(firstMatch(routes, "/unknown")).toEqual({ src: "/(.*)", dest: "/__server" });
  });

  it("uses fallback function when staticNotFound is enabled but 404.html does not exist", async () => {
    const routes = await buildRoutes({
      vercel: { staticNotFound: true },
    } as Partial<NitroOptions>);
    expect(firstMatch(routes, "/unknown")).toEqual({ src: "/(.*)", dest: "/__server" });
  });

  it("uses static 404 route when staticNotFound is enabled and 404.html exists", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nitro-vercel-static-404-"));
    dirs.push(dir);
    const publicDir = join(dir, "static");
    await mkdir(publicDir, { recursive: true });
    await writeFile(join(publicDir, "404.html"), "<html>404</html>");

    const nitro = {
      _prerenderedRoutes: [],
      options: {
        baseURL: "/",
        static: false,
        framework: { name: "nitro", version: "3.x" },
        experimental: {},
        publicAssets: [],
        output: { dir, serverDir: join(dir, "functions/__server.func"), publicDir },
        routeRules: {},
        vercel: { staticNotFound: true },
      },
    } as unknown as Nitro;

    await generateStaticFiles(nitro);
    const config = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));

    expect(firstMatch(config.routes, "/unknown")).toMatchObject({
      src: "/(.*)",
      status: 404,
      dest: "/404.html",
    });
  });

  it("uses correct dest with baseURL when staticNotFound is enabled", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nitro-vercel-static-404-baseurl-"));
    dirs.push(dir);
    const publicDir = join(dir, "static/base");
    await mkdir(publicDir, { recursive: true });
    await writeFile(join(publicDir, "404.html"), "<html>404</html>");

    const nitro = {
      _prerenderedRoutes: [],
      options: {
        baseURL: "/base/",
        static: false,
        framework: { name: "nitro", version: "3.x" },
        experimental: {},
        publicAssets: [],
        output: { dir, serverDir: join(dir, "functions/__server.func"), publicDir },
        routeRules: {},
        vercel: { staticNotFound: true },
      },
    } as unknown as Nitro;

    await generateStaticFiles(nitro);
    const config = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));

    expect(firstMatch(config.routes, "/base/unknown")).toMatchObject({
      src: "/(.*)",
      status: 404,
      dest: "/base/404.html",
    });
  });

  it("preserves 404.html override when staticNotFound is enabled", async () => {
    // Without preserve404, 404.html at root gets rekeyed
    const overridesWithout = getPrerenderOverrides(
      [{ route: "/404", fileName: "404.html" }],
      false
    );
    expect(overridesWithout["404.html"]).toEqual({ path: "404" });

    // With preserve404, 404.html at root is not rekeyed
    const overridesWith = getPrerenderOverrides([{ route: "/404", fileName: "404.html" }], true);
    expect(overridesWith["404.html"]).toBeUndefined();
  });
});

describe("vercel config with a static 404 page and an SSR fallback", () => {
  async function buildConfig(
    opts: {
      has404?: boolean;
      o11Routes?: { route: string; dest: string }[];
      static?: boolean;
      routeRules?: Record<string, NormalizedRouteRules>;
      prerenderedRoutes?: PrerenderRoute[];
    } = {}
  ): Promise<VercelBuildConfigV3> {
    const dir = await mkdtemp(join(tmpdir(), "nitro-vercel-static-404-order-"));
    dirs.push(dir);
    const publicDir = join(dir, "static");
    await mkdir(publicDir, { recursive: true });
    if (opts.has404 !== false) {
      await writeFile(join(publicDir, "404.html"), "<html>404</html>");
    }

    const nitro = {
      _prerenderedRoutes: opts.prerenderedRoutes || [],
      options: {
        baseURL: "/",
        static: opts.static || false,
        framework: { name: "nitro", version: "3.x" },
        experimental: {},
        publicAssets: [],
        output: { dir, serverDir: join(dir, "functions/__server.func"), publicDir },
        routeRules: opts.routeRules || {},
        vercel: { staticNotFound: true },
      },
    } as unknown as Nitro;

    return generateBuildConfig(nitro, opts.o11Routes);
  }

  it("replaces the renderer fallback route with the static 404 route", async () => {
    const routes = (await buildConfig()).routes as Route[];
    expect(firstMatch(routes, "/unknown")).toMatchObject({
      src: "/(.*)",
      status: 404,
      dest: "/404.html",
    });
  });

  it("keeps an explicit catch-all handler as a function route", async () => {
    const routes = (
      await buildConfig({
        o11Routes: [
          { route: "/api/hello", dest: "/api/hello" },
          { route: "/**", dest: "/[...]" },
        ],
      })
    ).routes as Route[];

    // A catch-all the app registers itself is not the renderer fallback
    expect(firstMatch(routes, "/unknown")?.dest).toBe("/[...]");
    expect(firstMatch(routes, "/api/hello")?.dest).toBe("/api/hello");
  });

  it("keeps the renderer fallback route when no 404.html is found", async () => {
    const routes = (await buildConfig({ has404: false })).routes as Route[];
    expect(firstMatch(routes, "/unknown")?.dest).toBe("/__server");
  });

  // The static site preset returns before emitting a fallback route, so
  // preserving 404.html under its own name would drop the `/404` route.
  it("re-keys the prerendered 404.html for a static site build", async () => {
    const config = await buildConfig({
      static: true,
      prerenderedRoutes: [{ route: "/404", fileName: "404.html" }],
    });

    expect(config.overrides?.["404.html"]).toEqual({ path: "404" });
    expect((config.routes as Route[]).some((route) => route.dest === "/404.html")).toBe(false);
  });

  // An ISR catch-all route takes over the fallback, so the static 404 route is
  // not installed and 404.html keeps its `/404` route.
  it("re-keys the prerendered 404.html when an ISR catch-all takes over", async () => {
    const config = await buildConfig({
      routeRules: { "/**": { isr: 60 } },
      prerenderedRoutes: [{ route: "/404", fileName: "404.html" }],
    });

    expect(config.overrides?.["404.html"]).toEqual({ path: "404" });
    expect((config.routes as Route[]).some((route) => route.dest === "/404.html")).toBe(false);
  });
});
