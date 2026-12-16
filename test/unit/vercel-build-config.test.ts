import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Nitro, NitroOptions } from "nitro/types";

import { generateStaticFiles } from "../../src/presets/vercel/build-output.ts";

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
const warnings: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function buildRoutes(options: Partial<NitroOptions>): Promise<Route[]> {
  const dir = await mkdtemp(join(tmpdir(), "nitro-vercel-build-config-"));
  dirs.push(dir);
  const nitro = {
    _prerenderedRoutes: [],
    logger: { warn: (message: string) => warnings.push(message) },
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

describe("vercel config with `proxy: false`", () => {
  let routes: Route[];

  beforeAll(async () => {
    routes = await buildRoutes({
      routeRules: {
        "/api/**": { proxy: { to: "https://up.example.com/**" }, headers: { "x-api": "1" } },
        "/api/me/**": { proxy: false },
        "/api/me/cdn/**": { proxy: { to: "https://me.example.com/**" } },
        "/api/me/old": { redirect: { to: "/new", status: 307 } },
        "/api/me/hdr": { headers: { "x-api": "2" } },
        "/api/keep": { redirect: false },
        "/r/**": { redirect: { to: "/x", status: 307 } },
        "/r/keep": { proxy: false },
        "/mp/**": { proxy: { to: "https://example.com/**" }, headers: { "x-mp": "1" } },
        "GET /mp/me/**": { proxy: false },
        "GET /gp/**": { proxy: { to: "https://example.com/**" } },
        "GET /gp/me/**": { proxy: false },
      },
      publicAssets: [{ dir: "/public/api/me/assets", baseURL: "/api/me/assets", maxAge: 3600 }],
    } as Partial<NitroOptions>);
  });

  const rewrite = (path: string, method?: string) => {
    const route = firstMatch(routes, path, method);
    return route?.dest && path.replace(new RegExp(route.src!), route.dest);
  };
  const headers = (path: string) =>
    Object.assign(
      {},
      ...routes
        .filter((r) => r.src && r.continue && r.headers && new RegExp(r.src).test(path))
        .map((r) => r.headers)
    );

  it("keeps the opted out paths from the broader proxy", () => {
    expect(rewrite("/api/me")).toBe("/__server");
    expect(rewrite("/api/me/x")).toBe("/__server");
    expect(rewrite("/api/me/x/y")).toBe("/__server");
  });

  it("still proxies the rest of the broader rule", () => {
    expect(rewrite("/api/a/b")).toBe("https://up.example.com/a/b");
    expect(rewrite("/api/meta")).toBe("https://up.example.com/meta");
    expect(firstMatch(routes, "/api/a")?.headers).toEqual({ "x-api": "1" });
  });

  it("keeps more specific rules under an opted out path at the CDN", () => {
    expect(rewrite("/api/me/cdn/a")).toBe("https://me.example.com/a");
    expect(firstMatch(routes, "/api/me/old")).toMatchObject({
      status: 307,
      headers: { Location: "/new" },
    });
    const assetStop = routes.findIndex(
      (r) =>
        r.handle === "filesystem" ||
        (r.src && !r.continue && new RegExp(r.src).test("/api/me/assets/app.js"))
    );
    expect(routes[assetStop]).toEqual({ handle: "filesystem" });
  });

  // At runtime, the opted out paths still inherit the headers of the broader rule
  it("keeps the headers of the broader proxy on the opted out paths", () => {
    expect(headers("/api/me/x")).toEqual({ "x-api": "1" });
    expect(headers("/api/me/assets/app.js")).toMatchObject({ "x-api": "1" });
    expect(headers("/api/me/hdr")).toEqual({ "x-api": "2" });
    // Rewritten requests get them from the rewrite route only
    expect(headers("/api/a")).toEqual({});
  });

  it("only opts out of proxies with `proxy: false`", () => {
    expect(rewrite("/api/keep")).toBe("https://up.example.com/keep");
    expect(firstMatch(routes, "/r/keep")?.headers?.Location).toBe("/x");
  });

  it("leaves proxies with a method-scoped opt-out to the server function", () => {
    for (const method of ["GET", "POST"]) {
      for (const path of ["/mp/me/a", "/mp/other"]) {
        const route = firstMatch(routes, path, method);
        expect(route?.src).toBeDefined();
        expect(route?.dest).toBeUndefined();
      }
    }
    expect(routes.some((r) => r.dest === "https://example.com/$1" && !r.methods)).toBe(false);
    expect(headers("/mp/other")).toEqual({ "x-mp": "1" });
  });

  it("keeps opted out paths from a method-scoped proxy", () => {
    expect(rewrite("/gp/me/a", "GET")).toBe("/__server");
    expect(rewrite("/gp/other", "GET")).toBe("https://example.com/other");
  });

  it("keeps opted out paths from the broader proxy with a baseURL", async () => {
    const routes = await buildRoutes({
      baseURL: "/base/",
      routeRules: {
        "/api/**": { proxy: { to: "https://up.example.com/**" } },
        "/api/me/**": { proxy: false },
      },
    } as Partial<NitroOptions>);
    expect(firstMatch(routes, "/base/api/me/x")?.dest).toBe("/__server");
    const route = firstMatch(routes, "/base/api/a");
    expect("/base/api/a".replace(new RegExp(route!.src!), route!.dest!)).toBe(
      "https://up.example.com/a"
    );
  });

  it("serves the opted out paths from the filesystem with `vercel-static`", async () => {
    const routes = await buildRoutes({
      static: true,
      routeRules: {
        "/api/**": { proxy: { to: "https://up.example.com/**" }, headers: { "x-api": "1" } },
        "/api/me/**": { proxy: false },
      },
    } as Partial<NitroOptions>);
    expect(firstMatch(routes, "/api/me/x")).toBeUndefined();
    expect(
      routes.find((r) => r.continue && r.src && new RegExp(r.src).test("/api/me/x"))?.headers
    ).toEqual({ "x-api": "1" });
  });

  it("does not change the config without `proxy: false`", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "/api/**": { proxy: { to: "https://up.example.com/**" }, headers: { "x-api": "1" } },
      },
    } as Partial<NitroOptions>);
    expect(routes[0]).toEqual({
      src: "^\\/api(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
      dest: "https://up.example.com/$1",
      headers: { "x-api": "1" },
    });
  });

  it("keeps the headers of the broader proxy off opted out paths with `headers: false`", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "/api/**": { proxy: { to: "https://up.example.com/**" }, headers: { "x-api": "1" } },
        "/api/me/**": { proxy: false, headers: false },
        "/api/other/**": { proxy: false },
      },
    } as Partial<NitroOptions>);
    const headers = (path: string) =>
      routes.filter((r) => r.continue && r.src && new RegExp(r.src).test(path));
    expect(headers("/api/me/x")).toEqual([]);
    expect(headers("/api/other/x")).toMatchObject([{ headers: { "x-api": "1" } }]);
  });
});

// Opt-outs that h3 may or may not apply over a rule, depending on the order of
// the route patterns, so that a route cannot tell where they apply
describe("vercel config with overlapping opt-outs", () => {
  const cases: [Record<string, string>, string][] = [
    [{ rule: "/api/v1/**", optOut: "/api/*/private" }, "/api/v1/private"],
    [{ rule: "/api/:v/**", optOut: "/api/*/private" }, "/api/v1/private"],
    [{ rule: "/:t/api/**", optOut: "/acme/**" }, "/acme/api/a"],
    [{ rule: "/a/**", optOut: "/a/*" }, "/a/x"],
    [{ rule: "/a/:x/**", optOut: "/a/:y/**" }, "/a/1/z"],
    // reversed: h3 applies the rule here
    [{ rule: "/api/*/private", optOut: "/api/v1/**" }, "/api/v1/private"],
    [{ rule: "/a/*", optOut: "/a/**" }, "/a/x"],
  ];

  for (const [{ rule, optOut }, path] of cases) {
    it(`leaves \`${rule}\` with \`${optOut}\` opted out to the server function`, async () => {
      const routes = await buildRoutes({
        routeRules: {
          [rule]: { proxy: { to: "https://up.example.com/**" } },
          [optOut]: { proxy: false },
          [`/r${rule}`]: { redirect: { to: "https://r.example.com/**", status: 307 } },
          [`/r${optOut}`]: { redirect: false },
        },
      } as Partial<NitroOptions>);
      for (const prefix of ["", "/r"]) {
        const route = firstMatch(routes, prefix + path);
        expect(route).toMatchObject({ src: expect.any(String) });
        expect(route?.dest).toBeUndefined();
        expect(route?.status).toBeUndefined();
      }
    });
  }

  // h3 applies the method-scoped rule, whatever the order of the keys
  it.each([false, true])(
    "keeps a method-scoped rule over an opt-out of the same path (static: %s)",
    async (isStatic) => {
      const routes = await buildRoutes({
        static: isStatic,
        routeRules: {
          "GET /a/**": { proxy: { to: "https://up.example.com/**" } },
          "/a/**": { proxy: false },
          "/b/**": { proxy: false },
          "GET /b/**": { proxy: { to: "https://up.example.com/**" } },
          "GET /r/**": { redirect: { to: "https://r.example.com/**", status: 307 } },
          "/r/**": { redirect: false },
        },
      } as Partial<NitroOptions>);
      expect(firstMatch(routes, "/a/x", "GET")?.dest).toBe("https://up.example.com/$1");
      expect(firstMatch(routes, "/b/x", "GET")?.dest).toBe("https://up.example.com/$1");
      expect(firstMatch(routes, "/r/x", "GET")?.headers?.Location).toBe("https://r.example.com/$1");
      const other = isStatic ? undefined : "/__server";
      expect(firstMatch(routes, "/a/x", "POST")?.dest).toBe(other);
      expect(firstMatch(routes, "/r/x", "POST")?.dest).toBe(other);
    }
  );

  // Vercel matches the raw path, which h3 normalizes first
  describe("with other spellings of an opted out path", () => {
    const routeRules = {
      "/api/**": { proxy: { to: "https://up.example.com/**" } },
      "/api/me/**": { proxy: false },
      "/api/@me/**": { proxy: false },
      "/r/**": { redirect: { to: "https://r.example.com/**", status: 307 } },
      "/r/me/**": { redirect: false },
      "/plain/**": { proxy: { to: "https://up.example.com/**" } },
      "/self/**": { redirect: { to: "/self/v2/**", status: 302 } },
    } as Partial<NitroOptions>["routeRules"];
    const isCDN = (route?: Route) => !!(route?.dest?.startsWith("https:") || route?.status);

    it.each([
      "/api/%6De/x",
      "/api/%6de/x",
      "/api/x/../me/y",
      "/api/./me/y",
      "/api/x/..",
      "/r/%6De/x",
      "/r/x/../me/y",
    ])("keeps %s off the CDN", async (path) => {
      const routes = await buildRoutes({ routeRules });
      expect(firstMatch(routes, path)?.dest).toBe("/__server");
      const staticRoutes = await buildRoutes({ routeRules, static: true });
      expect(isCDN(firstMatch(staticRoutes, path))).toBe(false);
    });

    it.each(["/api/a%20b", "/api/caf%C3%A9", "/api/a%2Fb", "/api/.well-known/a..b", "/api/..."])(
      "keeps %s at the CDN",
      async (path) => {
        expect(isCDN(firstMatch(await buildRoutes({ routeRules }), path))).toBe(true);
      }
    );

    it("leaves escapes of reserved characters to the server function, if there is one", async () => {
      const routes = await buildRoutes({ routeRules });
      expect(firstMatch(routes, "/api/%40me/x")?.dest).toBe("/__server");
      const staticRoutes = await buildRoutes({ routeRules, static: true });
      expect(isCDN(firstMatch(staticRoutes, "/api/users/a%40b.com"))).toBe(true);
    });

    it("does not change rules without an opt-out", async () => {
      const routes = await buildRoutes({ routeRules });
      expect(isCDN(firstMatch(routes, "/plain/%6De/../x"))).toBe(true);
      expect(isCDN(firstMatch(routes, "/self/%6De"))).toBe(true);
    });
  });

  it("keeps strictly nested opt-outs at the CDN", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "/api/:v/**": { proxy: { to: "https://up.example.com/**" } },
        "/api/v1/private/**": { proxy: false },
        "/api/:w/private/x": { proxy: false },
      },
    } as Partial<NitroOptions>);
    expect(firstMatch(routes, "/api/v1/private/y")?.dest).toBe("/__server");
    expect(firstMatch(routes, "/api/v2/private/x")?.dest).toBe("/__server");
    const route = firstMatch(routes, "/api/v2/private/y");
    expect("/api/v2/private/y".replace(new RegExp(route!.src!), route!.dest!)).toBe(
      "https://up.example.com/private/y"
    );
  });

  it("leaves a rule with too many opt-outs for a route to the server function", async () => {
    const optOuts = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [`/api/item-${i}/**`, { proxy: false }])
    );
    const routes = await buildRoutes({
      routeRules: { "/api/**": { proxy: { to: "https://up.example.com/**" } }, ...optOuts },
    } as Partial<NitroOptions>);
    // https://github.com/vercel/vercel/blob/main/packages/routing-utils/src/schemas.ts
    expect(routes.every((r) => !r.src || r.src.length <= 4096)).toBe(true);
    const route = firstMatch(routes, "/api/a");
    expect(route).toMatchObject({ src: expect.any(String) });
    expect(route?.dest).toBeUndefined();
  });
});

// `vercel-static` has no server function to leave a rule to
describe("vercel-static config with opt-outs", () => {
  let routes: Route[];

  beforeAll(async () => {
    routes = await buildRoutes({
      static: true,
      routeRules: {
        "/mp/**": { proxy: { to: "https://up.example.com/**" } },
        "GET /mp/me/**": { proxy: false },
        "/m/**": { redirect: { to: "https://r.example.com/**", status: 307 } },
        "GET /m/keep": { redirect: false },
        "/api/v1/**": { proxy: { to: "https://up.example.com/**" } },
        "/api/*/private": { proxy: false },
        "/many/**": { proxy: { to: "https://up.example.com/**" } },
        ...Object.fromEntries(
          Array.from({ length: 100 }, (_, i) => [`/many/item-${i}/**`, { proxy: false }])
        ),
      },
    } as Partial<NitroOptions>);
  });

  it("keeps rules with a method-scoped opt-out at the CDN, without the opted out paths", () => {
    for (const method of ["GET", "POST"]) {
      expect(firstMatch(routes, "/mp/other", method)?.dest).toBe("https://up.example.com/$1");
      expect(firstMatch(routes, "/mp/me/a", method)).toBeUndefined();
      expect(firstMatch(routes, "/m/other", method)?.headers?.Location).toBe(
        "https://r.example.com/$1"
      );
      expect(firstMatch(routes, "/m/keep", method)).toBeUndefined();
    }
  });

  it("keeps rules with an overlapping opt-out at the CDN, without the opted out paths", () => {
    expect(firstMatch(routes, "/api/v1/other")?.dest).toBe("https://up.example.com/$1");
    expect(firstMatch(routes, "/api/v1/private")).toBeUndefined();
  });

  it("warns about a rule with too many opt-outs for a route", () => {
    expect(routes.every((r) => !r.src || r.src.length <= 4096)).toBe(true);
    expect(warnings).toContainEqual(expect.stringContaining("`/many/**`"));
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
