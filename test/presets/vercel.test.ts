import { promises as fsp } from "node:fs";
import { Server, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { resolve, join, basename } from "pathe";
import { joinURL } from "ufo";
import { routeToRegExp } from "rou3";
import { describe, expect, it, vi, beforeAll, afterAll } from "vitest";
import { isBun } from "std-env";
import { setupTest, testNitro, fixtureDir } from "../tests.ts";
import { toFetchHandler } from "srvx/node";

const presetFixturesDir = resolve(import.meta.dirname, "fixtures");

const VERCEL_REQUEST_CONTEXT = Symbol.for("@vercel/request-context");

// NOTE: Always prefer extending the existing `nitro:preset:vercel:web` matrix
// (its setup/build is shared across assertions) over adding new top-level
// `describe` blocks, which trigger a separate build and slow down CI.

describe("nitro:preset:vercel:web", async () => {
  const TEST_HASH_SALT = "initial";

  // Example salt used to exercise `VERCEL_HASH_SALT` namespacing of immutable
  // static files. Set around the (build-time) `setupTest` below and restored
  // immediately after so it does not leak into other builds.
  const prevHashSalt = process.env.VERCEL_HASH_SALT;
  process.env.VERCEL_HASH_SALT = TEST_HASH_SALT;

  const ctx = await setupTest("vercel", {
    outDirSuffix: "-web",
    config: {
      features: { websocket: true },
      handlers: [
        {
          route: "/_ws",
          handler: resolve(presetFixturesDir, "websocket.ts"),
        },
        {
          route: "/slash",
          handler: resolve(presetFixturesDir, "slash.ts"),
        },
      ],
      prerender: {
        // trailing slash on purpose (#4392)
        routes: ["/slash/"],
      },
      routeRules: {
        "/rules/nested/keep": { redirect: false, headers: { "x-keep": "keep" } },
        "/rules/scoped/**": { redirect: false, headers: { "x-scoped": "scoped" } },
        "/rules/scoped/old": { redirect: "/base" },
        "/rules/isr-true/**": { isr: true },
        "/rules/isr-query-empty/**": { isr: { allowQuery: [] } },
        "/rules/isr-query-nopass/**": { isr: { allowQuery: ["q"], passQuery: false } },
        // Vercel rejects routes with empty `headers`
        "/rules/cors-only": { cors: true },
        "/rules/cors-empty-headers/**": { cors: true, headers: {} },
        "/rules/cdn-empty-headers/**": { proxy: "https://cdn.jsdelivr.net/**", headers: {} },
        "/rules/cdn-optout/**": {
          proxy: "https://cdn.jsdelivr.net/**",
          headers: { "x-cdn": "cdn" },
        },
        "/rules/cdn-optout/keep/**": { proxy: false },
        // Public asset dirs are served without the server function, that applies `cors`
        "/build/**": { cors: true },
      },
      vercel: {
        queues: {
          triggers: [
            { topic: "orders", retryAfterSeconds: 60 },
            { topic: "notifications", initialDelaySeconds: 10 },
          ],
        },
      },
    },
  });

  if (prevHashSalt === undefined) {
    delete process.env.VERCEL_HASH_SALT;
  } else {
    process.env.VERCEL_HASH_SALT = prevHashSalt;
  }

  const staticNotFoundCtx = await setupTest("vercel", {
    outDirSuffix: "-static-not-found",
    config: {
      handlers: [
        {
          route: "/404.html",
          handler: resolve(presetFixturesDir, "vercel-static-404.ts"),
        },
      ],
      prerender: { routes: ["/404.html"] },
      serverEntry: false,
      vercel: { staticNotFound: true },
    },
  });

  it("routes unmatched paths to a prerendered 404 when enabled", async () => {
    const config = await fsp
      .readFile(resolve(staticNotFoundCtx.outDir, "config.json"), "utf8")
      .then((r) => JSON.parse(r));
    const notFoundRoute = config.routes.at(-1);

    expect(notFoundRoute).toEqual({
      src: "/(.*)",
      status: 404,
      dest: "/404.html",
    });
    expect(
      config.routes.findIndex((route: { handle?: string }) => route.handle === "filesystem")
    ).toBeLessThan(config.routes.indexOf(notFoundRoute));
    await expect(
      fsp.readFile(resolve(staticNotFoundCtx.outDir, "static/404.html"), "utf8")
    ).resolves.toContain("Static not found");
  });

  testNitro(
    ctx,
    async () => {
      const { fetch: fetchHandler } = await import(
        resolve(ctx.outDir, "functions/__server.func/index.mjs")
      ).then((r) => r.default || r);
      return async ({ url, ...options }) => {
        const req = new Request(new URL(url, "https://example.com"), options);
        const res = await fetchHandler(req, {
          waitUntil: vi.fn(),
        });
        return res;
      };
    },
    (_ctx, callHandler) => {
      it("should add route rules to config", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        if (isBun) {
          // Prerendered with Bun, which uses its own default content type for text bodies
          expect(config.overrides["json-string"].contentType).toBe("text/plain;charset=utf-8");
          config.overrides["json-string"].contentType = "text/plain; charset=UTF-8";
        }
        expect(config).toMatchInlineSnapshot(`
          {
            "crons": [
              {
                "path": "/_vercel/cron",
                "schedule": "* * * * *",
              },
            ],
            "framework": {
              "name": "nitro",
              "version": "3.x",
            },
            "overrides": {
              "api/hello": {
                "contentType": "application/json;charset=UTF-8",
              },
              "api/param/hidden": {
                "contentType": "text/plain; custom",
              },
              "api/param/prerender1": {
                "contentType": "text/plain; custom",
              },
              "api/param/prerender3": {
                "contentType": "text/plain; custom",
              },
              "api/param/prerender4": {
                "contentType": "text/plain; custom",
              },
              "json-string": {
                "contentType": "text/plain; charset=UTF-8",
              },
            },
            "routes": [
              {
                "continue": true,
                "headers": {
                  "x-test": "test",
                },
                "src": "^(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "continue": true,
                "headers": {
                  "cache-control": "s-maxage=60",
                },
                "src": "^\\/rules\\/headers\\/?$",
              },
              {
                "continue": true,
                "headers": {
                  "access-control-allow-methods": "GET",
                },
                "src": "^\\/rules\\/cors\\/?$",
              },
              {
                "continue": true,
                "headers": {
                  "x-test": "test",
                },
                "src": "^\\/rules\\/nested(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "continue": true,
                "headers": {
                  "x-keep": "keep",
                },
                "src": "^\\/rules\\/nested\\/keep\\/?$",
              },
              {
                "continue": true,
                "headers": {
                  "x-scoped": "scoped",
                },
                "src": "^\\/rules\\/scoped(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "continue": true,
                "headers": {
                  "x-cdn": "cdn",
                },
                "src": "^\\/rules\\/cdn-optout(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "continue": true,
                "headers": {
                  "x-single": "single",
                },
                "src": "^\\/single-headers(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))?\\/?$",
              },
              {
                "continue": true,
                "headers": {
                  "cache-control": "public, max-age=3600, immutable",
                },
                "src": "^\\/build(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "continue": true,
                "headers": {
                  "access-control-allow-origin": "*",
                  "access-control-expose-headers": "*",
                },
                "src": "/build/(.*)",
              },
              {
                "dest": "https://cdn.jsdelivr.net/$1",
                "src": "^\\/cdn(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "headers": {
                  "Location": "/base",
                },
                "methods": [
                  "GET",
                  "HEAD",
                ],
                "src": "^\\/rules\\/method-scoped\\/redirect\\/?$",
                "status": 307,
              },
              {
                "dest": "https://cdn.jsdelivr.net/$1",
                "src": "^(?!(?:\\/rules\\/cdn-optout\\/keep(?:\\/(?:(?:[\\s\\S]*[^/])?\\/*?))??\\/?)$)\\/rules\\/cdn-optout(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "dest": "https://cdn.jsdelivr.net/$1",
                "src": "^\\/rules\\/cdn-empty-headers(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "headers": {
                  "Location": "/base",
                },
                "src": "^\\/rules\\/scoped\\/old\\/?$",
                "status": 307,
              },
              {
                "src": "^\\/rules\\/proxy\\/legacy(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "headers": {
                  "Location": "/other",
                },
                "src": "^\\/rules\\/nested\\/override\\/?$",
                "status": 307,
              },
              {
                "headers": {
                  "Location": "/base",
                },
                "src": "^(?!(?:\\/rules\\/nested\\/keep\\/?)$)\\/rules\\/nested(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
                "status": 307,
              },
              {
                "headers": {
                  "Location": "/base",
                },
                "src": "^\\/rules\\/redirect\\/?$",
                "status": 307,
              },
              {
                "headers": {
                  "Location": "/$1",
                },
                "src": "^\\/rules\\/redirect\\/legacy(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
                "status": 307,
              },
              {
                "src": "^\\/rules\\/redirect\\/wildcard-query(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "headers": {
                  "Location": "https://nitro.build/$1",
                },
                "src": "^\\/rules\\/redirect\\/wildcard(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
                "status": 307,
              },
              {
                "headers": {
                  "Location": "https://nitro.build/",
                },
                "src": "^\\/rules\\/redirect\\/obj\\/?$",
                "status": 308,
              },
              {
                "src": "^\\/api\\/proxy(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "handle": "filesystem",
              },
              {
                "continue": false,
                "headers": {
                  "cache-control": "no-store",
                },
                "src": "/build/(.*)",
                "status": 404,
              },
              {
                "dest": "/rules/isr-query-nopass/[...]-isr?__isr_route=$__isr_route",
                "src": "^(?<__isr_route>\\/rules\\/isr-query-nopass(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?)$",
              },
              {
                "dest": "/rules/isr-query-empty/[...]-isr?__isr_route=$__isr_route",
                "src": "^(?<__isr_route>\\/rules\\/isr-query-empty(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?)$",
              },
              {
                "dest": "/rules/isr-true/[...]-isr?__isr_route=$__isr_route",
                "src": "^(?<__isr_route>\\/rules\\/isr-true(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?)$",
              },
              {
                "dest": "/__server",
                "src": "^(?<__isr_route>\\/rules\\/_\\/cached\\/noncached\\/?)$",
              },
              {
                "dest": "/rules/_/cached/[...]-isr?__isr_route=$__isr_route",
                "src": "^(?<__isr_route>\\/rules\\/_\\/cached(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?)$",
              },
              {
                "dest": "/rules/_/noncached/cached-isr?__isr_route=$__isr_route",
                "src": "^(?<__isr_route>\\/rules\\/_\\/noncached\\/cached\\/?)$",
              },
              {
                "dest": "/__server",
                "src": "^(?<__isr_route>\\/rules\\/_\\/noncached(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?)$",
              },
              {
                "dest": "/rules/isr-ttl/[...]-isr?__isr_route=$__isr_route",
                "src": "^(?<__isr_route>\\/rules\\/isr-ttl(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?)$",
              },
              {
                "dest": "/rules/isr/[...]-isr?__isr_route=$__isr_route",
                "src": "^(?<__isr_route>\\/rules\\/isr(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?)$",
              },
              {
                "dest": "/__server",
                "src": "^(?<__isr_route>\\/rules\\/dynamic\\/?)$",
              },
              {
                "dest": "/_vercel/queues/consumer",
                "src": "^\\/_vercel\\/queues\\/consumer\\/?$",
              },
              {
                "dest": "/rules/isr/[...]",
                "src": "^\\/rules\\/isr(?:\\/(?<_0>(?:[\\s\\S]*[^/])?\\/*?))??\\/?$",
              },
              {
                "dest": "/api/echo",
                "src": "^\\/api\\/echo\\/?$",
              },
              {
                "dest": "/api/hello",
                "src": "^\\/api\\/hello\\/?$",
              },
              {
                "dest": "/_vercel/queues/consumer",
                "src": "^\\/_vercel\\/queues\\/consumer\\/?$",
              },
              {
                "dest": "/_vercel/cron",
                "src": "^\\/_vercel\\/cron\\/?$",
              },
              {
                "dest": "/traced-root-export",
                "src": "^\\/traced-root-export\\/?$",
              },
              {
                "dest": "/virtual",
                "src": "^\\/virtual\\/?$",
              },
              {
                "dest": "/_ws",
                "src": "^\\/_ws\\/?$",
              },
              {
                "dest": "/ws-shared",
                "src": "^\\/ws-shared\\/?$",
              },
              {
                "dest": "/wasm/static-import",
                "src": "^\\/wasm\\/static-import\\/?$",
              },
              {
                "dest": "/wasm/dynamic-import",
                "src": "^\\/wasm\\/dynamic-import\\/?$",
              },
              {
                "dest": "/wait-until",
                "src": "^\\/wait-until\\/?$",
              },
              {
                "dest": "/tasks/[...name]",
                "src": "^\\/tasks(?:\\/(?<name>(?:[\\s\\S]*[^/])?\\/*?))?\\/?$",
              },
              {
                "dest": "/stream",
                "src": "^\\/stream\\/?$",
              },
              {
                "dest": "/static-flags",
                "src": "^\\/static-flags\\/?$",
              },
              {
                "dest": "/single-headers/[id]",
                "src": "^\\/single-headers\\/(?<id>[^/]+)\\/?$",
              },
              {
                "dest": "/server-timing/total",
                "src": "^\\/server-timing\\/total\\/?$",
              },
              {
                "dest": "/server-timing/throw",
                "src": "^\\/server-timing\\/throw\\/?$",
              },
              {
                "dest": "/server-timing/kv",
                "src": "^\\/server-timing\\/kv\\/?$",
              },
              {
                "dest": "/server-timing/custom",
                "src": "^\\/server-timing\\/custom\\/?$",
              },
              {
                "dest": "/server-timing/custom-throw",
                "src": "^\\/server-timing\\/custom-throw\\/?$",
              },
              {
                "dest": "/server-timing/cached/[id]",
                "src": "^\\/server-timing\\/cached\\/(?<id>[^/]+)\\/?$",
              },
              {
                "dest": "/rules/swr/server-timing/cached/[id]",
                "src": "^\\/rules\\/swr\\/server-timing\\/cached\\/(?<id>[^/]+)\\/?$",
              },
              {
                "dest": "/rules/swr/middleware-order",
                "src": "^\\/rules\\/swr\\/middleware-order\\/?$",
              },
              {
                "dest": "/rules/[...slug]",
                "src": "^\\/rules(?:\\/(?<slug>(?:[\\s\\S]*[^/])?\\/*?))?\\/?$",
              },
              {
                "dest": "/replace",
                "src": "^\\/replace\\/?$",
              },
              {
                "dest": "/raw",
                "src": "^\\/raw\\/?$",
              },
              {
                "dest": "/node-compat",
                "src": "^\\/node-compat\\/?$",
              },
              {
                "dest": "/modules",
                "src": "^\\/modules\\/?$",
              },
              {
                "dest": "/literal--v1----",
                "src": "^\\/literal\\(v1\\)\\+\\/?$",
              },
              {
                "dest": "/jsx",
                "src": "^\\/jsx\\/?$",
              },
              {
                "dest": "/json-import",
                "src": "^\\/json-import\\/?$",
              },
              {
                "dest": "/imports",
                "src": "^\\/imports\\/?$",
              },
              {
                "dest": "/import-attributes",
                "src": "^\\/import-attributes\\/?$",
              },
              {
                "dest": "/icon.png",
                "src": "^\\/icon\\.png\\/?$",
              },
              {
                "dest": "/file",
                "src": "^\\/file\\/?$",
              },
              {
                "dest": "/fetch",
                "src": "^\\/fetch\\/?$",
              },
              {
                "dest": "/fetch-public-asset",
                "src": "^\\/fetch-public-asset\\/?$",
              },
              {
                "dest": "/fast-response",
                "src": "^\\/fast-response\\/?$",
              },
              {
                "dest": "/errors/throw",
                "src": "^\\/errors\\/throw\\/?$",
              },
              {
                "dest": "/errors/stack",
                "src": "^\\/errors\\/stack\\/?$",
              },
              {
                "dest": "/errors/err-headers",
                "src": "^\\/errors\\/err-headers\\/?$",
              },
              {
                "dest": "/errors/captured",
                "src": "^\\/errors\\/captured\\/?$",
              },
              {
                "dest": "/env",
                "src": "^\\/env\\/?$",
              },
              {
                "dest": "/embedded-kit",
                "src": "^\\/embedded-kit\\/?$",
              },
              {
                "dest": "/context",
                "src": "^\\/context\\/?$",
              },
              {
                "dest": "/config",
                "src": "^\\/config\\/?$",
              },
              {
                "dest": "/cjs-builtins",
                "src": "^\\/cjs-builtins\\/?$",
              },
              {
                "dest": "/bundler-esm",
                "src": "^\\/bundler-esm\\/?$",
              },
              {
                "dest": "/build-plugins",
                "src": "^\\/build-plugins\\/?$",
              },
              {
                "dest": "/assets/md",
                "src": "^\\/assets\\/md\\/?$",
              },
              {
                "dest": "/assets/all",
                "src": "^\\/assets\\/all\\/?$",
              },
              {
                "dest": "/assets/[id]",
                "src": "^\\/assets\\/(?<id>[^/]+)\\/?$",
              },
              {
                "dest": "/asset-url",
                "src": "^\\/asset-url\\/?$",
              },
              {
                "dest": "/api/test/[...]/foo",
                "src": "^\\/api\\/test\\/(?<_0>[\\s\\S]*)\\/foo\\/?$",
              },
              {
                "dest": "/api/wildcard/[...param]",
                "src": "^\\/api\\/wildcard(?:\\/(?<param>(?:[\\s\\S]*[^/])?\\/*?))?\\/?$",
              },
              {
                "dest": "/api/upload",
                "src": "^\\/api\\/upload\\/?$",
              },
              {
                "dest": "/api/storage/legacy",
                "src": "^\\/api\\/storage\\/legacy\\/?$",
              },
              {
                "dest": "/api/storage/item",
                "src": "^\\/api\\/storage\\/item\\/?$",
              },
              {
                "dest": "/api/storage/env",
                "src": "^\\/api\\/storage\\/env\\/?$",
              },
              {
                "dest": "/api/param/[test_id]",
                "src": "^\\/api\\/param\\/(?<test_id>[^/]+)\\/?$",
              },
              {
                "dest": "/api/middleware-order",
                "src": "^\\/api\\/middleware-order\\/?$",
              },
              {
                "dest": "/api/methods/no-head",
                "src": "^\\/api\\/methods\\/no-head\\/?$",
              },
              {
                "dest": "/api/methods/search",
                "src": "^\\/api\\/methods\\/search\\/?$",
              },
              {
                "dest": "/api/methods/head",
                "src": "^\\/api\\/methods\\/head\\/?$",
              },
              {
                "dest": "/api/methods/guarded",
                "src": "^\\/api\\/methods\\/guarded\\/?$",
              },
              {
                "dest": "/api/methods/get",
                "src": "^\\/api\\/methods\\/get\\/?$",
              },
              {
                "dest": "/api/methods/foo.get",
                "src": "^\\/api\\/methods\\/foo\\.get\\/?$",
              },
              {
                "dest": "/api/meta/test",
                "src": "^\\/api\\/meta\\/test\\/?$",
              },
              {
                "dest": "/api/kebab",
                "src": "^\\/api\\/kebab\\/?$",
              },
              {
                "dest": "/api/headers",
                "src": "^\\/api\\/headers\\/?$",
              },
              {
                "dest": "/api/echo",
                "src": "^\\/api\\/echo\\/?$",
              },
              {
                "dest": "/api/db",
                "src": "^\\/api\\/db\\/?$",
              },
              {
                "dest": "/api/catch-all/[...slug]",
                "src": "^\\/api\\/catch-all(?:\\/(?<slug>(?:[\\s\\S]*[^/])?\\/*?))?\\/?$",
              },
              {
                "dest": "/api/catch-all-index",
                "src": "^\\/api\\/catch-all-index\\/?$",
              },
              {
                "dest": "/api/catch-all-index/[...slug]",
                "src": "^\\/api\\/catch-all-index(?:\\/(?<slug>(?:[\\s\\S]*[^/])?\\/*?))?\\/?$",
              },
              {
                "dest": "/api/cached",
                "src": "^\\/api\\/cached\\/?$",
              },
              {
                "dest": "/api/cached-middleware",
                "src": "^\\/api\\/cached-middleware\\/?$",
              },
              {
                "dest": "/api/body-size",
                "src": "^\\/api\\/body-size\\/?$",
              },
              {
                "dest": "/route-group",
                "src": "^\\/route-group\\/?$",
              },
              {
                "dest": "/500",
                "src": "^\\/500\\/?$",
              },
              {
                "dest": "/__server",
                "src": "/(.*)",
              },
            ],
            "version": 3,
          }
        `);
      });

      it("should apply immutable buildAssetsDir and write manifest", async () => {
        // `vercel.immutableStaticFiles` relocates build assets under the
        // reserved `_vercel/immutable` base (namespaced by the optional
        // `VERCEL_HASH_SALT` and the framework name) and emits an
        // `immutable.json` manifest mapping each file to its full content hash.
        const expectedDir = joinURL(
          "_vercel/immutable",
          TEST_HASH_SALT,
          ctx.nitro!.options.framework.name || ""
        );
        expect(ctx.nitro!.options.buildAssetsDir).toBe(expectedDir);
        expect(expectedDir).toBe(`_vercel/immutable/${TEST_HASH_SALT}/nitro`);

        const manifest = await fsp
          .readFile(resolve(ctx.outDir, "immutable.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(manifest.version).toBe(1);
        expect(manifest.hashes).toBeTypeOf("object");
      });

      it("should not write routes with empty headers", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(
          config.routes.filter(
            (route: { headers?: object }) =>
              route.headers && Object.keys(route.headers).length === 0
          )
        ).toEqual([]);
      });

      it("should not cache missing immutable public assets", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        const filesystemIndex = config.routes.findIndex(
          (route: { handle?: string }) => route.handle === "filesystem"
        );

        expect(config.routes[filesystemIndex + 1]).toEqual({
          src: "/build/(.*)",
          status: 404,
          headers: {
            "cache-control": "no-store",
          },
          continue: false,
        });
      });

      it("should not duplicate the public asset cache-control rule", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        const filesystemIndex = config.routes.findIndex(
          (route: { handle?: string }) => route.handle === "filesystem"
        );

        // `/build` has a `maxAge`, so its header comes from the route rule
        const cacheRules = config.routes
          .slice(0, filesystemIndex)
          .filter(
            (route: { src?: string; headers?: Record<string, string> }) =>
              route.src &&
              new RegExp(route.src).test("/build/file.js") &&
              route.headers?.["cache-control"]
          );
        expect(cacheRules).toEqual([
          {
            src: routeToRegExp("/build/**").source,
            headers: { "cache-control": "public, max-age=3600, immutable" },
            continue: true,
          },
        ]);
      });

      it("should order header-only rules from least to most specific", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        const headerRoutes = config.routes
          .filter(
            (route: { continue?: boolean; status?: number }) => route.continue && !route.status
          )
          .map((route: { src: string }) => route.src);
        const catchAllIndex = headerRoutes.indexOf(routeToRegExp("/**").source);
        expect(catchAllIndex).toBeGreaterThanOrEqual(0);
        expect(catchAllIndex).toBeLessThan(
          headerRoutes.indexOf(routeToRegExp("/rules/headers").source)
        );
      });

      it("should keep `redirect: false` paths out of broader redirects only", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        // Vercel stops at the first matching route that does not `continue`
        const firstMatch = (path: string) =>
          config.routes.find(
            (route: { src?: string; continue?: boolean }) =>
              route.src && !route.continue && new RegExp(route.src).test(path)
          );
        const headerRoute = (route: string) =>
          config.routes.find((r: { src?: string }) => r.src === routeToRegExp(route).source);

        expect(headerRoute("/rules/nested/keep")).toMatchObject({
          headers: { "x-keep": "keep" },
          continue: true,
        });
        expect(firstMatch("/rules/nested/keep")).toMatchObject({ dest: "/rules/[...slug]" });
        expect(firstMatch("/rules/nested/other")?.headers?.Location).toBe("/base");

        // More specific rules under a `redirect: false` path still run at the edge (#4655)
        expect(headerRoute("/rules/scoped/**")).toMatchObject({
          headers: { "x-scoped": "scoped" },
          continue: true,
        });
        expect(firstMatch("/rules/scoped/old")).toMatchObject({
          status: 307,
          headers: { Location: "/base" },
        });
      });

      it("should keep `proxy: false` paths out of broader CDN rewrites", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        const firstMatch = (path: string) =>
          config.routes.find(
            (route: { src?: string; continue?: boolean }) =>
              route.src && !route.continue && new RegExp(route.src).test(path)
          );

        expect(firstMatch("/rules/cdn-optout/a")).toMatchObject({
          dest: "https://cdn.jsdelivr.net/$1",
        });
        expect(firstMatch("/rules/cdn-optout/keep/a")).toMatchObject({ dest: "/rules/[...slug]" });

        // The server function applies the headers of the broader rule
        const { data, headers } = await callHandler({ url: "/rules/cdn-optout/keep/a" });
        expect(data).toBe("/rules/cdn-optout/keep/a");
        expect(headers["x-cdn"]).toBe("cdn");
      });

      it("should generate prerender config", async () => {
        const readPrerenderConfig = (route: string) =>
          fsp
            .readFile(resolve(ctx.outDir, `functions${route}-isr.prerender-config.json`), "utf8")
            .then((r) => JSON.parse(r));
        // `allowQuery` set: `passQuery` is enabled so the handler sees the params (#4408)
        expect(await readPrerenderConfig("/rules/isr/[...]")).toMatchInlineSnapshot(`
          {
            "allowQuery": [
              "q",
              "__isr_route",
            ],
            "expiration": false,
            "passQuery": true,
          }
        `);
        // Explicit `passQuery: false` is respected
        expect(await readPrerenderConfig("/rules/isr-query-nopass/[...]")).toMatchInlineSnapshot(`
          {
            "allowQuery": [
              "q",
              "__isr_route",
            ],
            "expiration": false,
            "passQuery": false,
          }
        `);
        // Empty `allowQuery`, `isr: true` and `isr: <number>` are unchanged
        expect(await readPrerenderConfig("/rules/isr-query-empty/[...]")).toMatchInlineSnapshot(`
          {
            "allowQuery": [
              "__isr_route",
            ],
            "expiration": false,
          }
        `);
        expect(await readPrerenderConfig("/rules/isr-true/[...]")).toMatchInlineSnapshot(`
          {
            "expiration": false,
          }
        `);
        expect(await readPrerenderConfig("/rules/isr-ttl/[...]")).toMatchInlineSnapshot(`
          {
            "expiration": 60,
          }
        `);
      });

      const walkDir = async (path: string): Promise<string[]> => {
        const items: string[] = [];
        const dirname = basename(path);
        const entries = await fsp.readdir(path, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isFile()) {
            items.push(`${dirname}/${entry.name}`);
          } else if (entry.isSymbolicLink()) {
            items.push(`${dirname}/${entry.name} (symlink)`);
          } else if (/_\/|_.+|node_modules/.test(entry.name) || entry.name.endsWith(".func")) {
            items.push(`${dirname}/${entry.name}`);
          } else if (entry.isDirectory()) {
            items.push(...(await walkDir(join(path, entry.name))).map((i) => `${dirname}/${i}`));
          }
        }
        items.sort();
        return items;
      };

      it("should generated expected functions", async () => {
        const functionsDir = resolve(ctx.outDir, "functions");
        const functionsFiles = await walkDir(functionsDir);
        expect(functionsFiles).toMatchInlineSnapshot(`
          [
            "functions/500.func (symlink)",
            "functions/__server.func",
            "functions/_vercel",
            "functions/_ws.func (symlink)",
            "functions/api/body-size.func (symlink)",
            "functions/api/cached-middleware.func (symlink)",
            "functions/api/cached.func (symlink)",
            "functions/api/catch-all-index.func (symlink)",
            "functions/api/catch-all-index/[...slug].func (symlink)",
            "functions/api/catch-all/[...slug].func (symlink)",
            "functions/api/db.func (symlink)",
            "functions/api/echo.func",
            "functions/api/headers.func (symlink)",
            "functions/api/hello.func",
            "functions/api/kebab.func (symlink)",
            "functions/api/meta/test.func (symlink)",
            "functions/api/methods/foo.get.func (symlink)",
            "functions/api/methods/get.func (symlink)",
            "functions/api/methods/guarded.func (symlink)",
            "functions/api/methods/head.func (symlink)",
            "functions/api/methods/no-head.func (symlink)",
            "functions/api/methods/search.func (symlink)",
            "functions/api/middleware-order.func (symlink)",
            "functions/api/param/[test_id].func (symlink)",
            "functions/api/storage/env.func (symlink)",
            "functions/api/storage/item.func (symlink)",
            "functions/api/storage/legacy.func (symlink)",
            "functions/api/test/[...]/foo.func (symlink)",
            "functions/api/upload.func (symlink)",
            "functions/api/wildcard/[...param].func (symlink)",
            "functions/asset-url.func (symlink)",
            "functions/assets/[id].func (symlink)",
            "functions/assets/all.func (symlink)",
            "functions/assets/md.func (symlink)",
            "functions/build-plugins.func (symlink)",
            "functions/bundler-esm.func (symlink)",
            "functions/cjs-builtins.func (symlink)",
            "functions/config.func (symlink)",
            "functions/context.func (symlink)",
            "functions/embedded-kit.func (symlink)",
            "functions/env.func (symlink)",
            "functions/errors/captured.func (symlink)",
            "functions/errors/err-headers.func (symlink)",
            "functions/errors/stack.func (symlink)",
            "functions/errors/throw.func (symlink)",
            "functions/fast-response.func (symlink)",
            "functions/fetch-public-asset.func (symlink)",
            "functions/fetch.func (symlink)",
            "functions/file.func (symlink)",
            "functions/icon.png.func (symlink)",
            "functions/import-attributes.func (symlink)",
            "functions/imports.func (symlink)",
            "functions/json-import.func (symlink)",
            "functions/jsx.func (symlink)",
            "functions/literal--v1----.func (symlink)",
            "functions/modules.func (symlink)",
            "functions/node-compat.func (symlink)",
            "functions/raw.func (symlink)",
            "functions/replace.func (symlink)",
            "functions/route-group.func (symlink)",
            "functions/rules/[...slug].func (symlink)",
            "functions/rules/_/cached/[...]-isr.func (symlink)",
            "functions/rules/_/cached/[...]-isr.prerender-config.json",
            "functions/rules/_/noncached/cached-isr.func (symlink)",
            "functions/rules/_/noncached/cached-isr.prerender-config.json",
            "functions/rules/isr-query-empty/[...]-isr.func (symlink)",
            "functions/rules/isr-query-empty/[...]-isr.prerender-config.json",
            "functions/rules/isr-query-nopass/[...]-isr.func (symlink)",
            "functions/rules/isr-query-nopass/[...]-isr.prerender-config.json",
            "functions/rules/isr-true/[...]-isr.func (symlink)",
            "functions/rules/isr-true/[...]-isr.prerender-config.json",
            "functions/rules/isr-ttl/[...]-isr.func (symlink)",
            "functions/rules/isr-ttl/[...]-isr.prerender-config.json",
            "functions/rules/isr/[...]-isr.func",
            "functions/rules/isr/[...]-isr.prerender-config.json",
            "functions/rules/swr/middleware-order.func (symlink)",
            "functions/rules/swr/server-timing/cached/[id].func (symlink)",
            "functions/server-timing/cached/[id].func (symlink)",
            "functions/server-timing/custom-throw.func (symlink)",
            "functions/server-timing/custom.func (symlink)",
            "functions/server-timing/kv.func (symlink)",
            "functions/server-timing/throw.func (symlink)",
            "functions/server-timing/total.func (symlink)",
            "functions/single-headers/[id].func (symlink)",
            "functions/static-flags.func (symlink)",
            "functions/stream.func (symlink)",
            "functions/tasks/[...name].func (symlink)",
            "functions/traced-root-export.func (symlink)",
            "functions/virtual.func (symlink)",
            "functions/wait-until.func (symlink)",
            "functions/wasm/dynamic-import.func (symlink)",
            "functions/wasm/static-import.func (symlink)",
            "functions/ws-shared.func (symlink)",
          ]
        `);
      });

      it("should create custom function directory for functionRules (not symlink)", async () => {
        const funcDir = resolve(ctx.outDir, "functions/api/hello.func");
        const stat = await fsp.lstat(funcDir);
        expect(stat.isDirectory()).toBe(true);
        expect(stat.isSymbolicLink()).toBe(false);
      });

      it("should write merged .vc-config.json with functionRules overrides", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "functions/api/hello.func/.vc-config.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(config.maxDuration).toBe(100);
        expect(config.handler).toBe("index.mjs");
        expect(config.launcherType).toBe("Nodejs");
        expect(config.supportsResponseStreaming).toBe(true);
      });

      it("should write functionRules with arbitrary fields", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "functions/api/echo.func/.vc-config.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(config.experimentalTriggers).toEqual([
          { type: "queue/v2beta", topic: "orders", consumer: "api_Secho" },
        ]);
        expect(config.handler).toBe("index.mjs");
      });

      it("should copy files inside functionRules directory from __server.func", async () => {
        const funcDir = resolve(ctx.outDir, "functions/api/hello.func");
        const indexStat = await fsp.lstat(resolve(funcDir, "index.mjs"));
        expect(indexStat.isFile()).toBe(true);
      });

      it("should preserve dependency symlink targets inside functionRules directories", async () => {
        const dependencyPath = "node_modules/@fixture/nitro-lib";
        const serverTarget = await fsp.readlink(
          resolve(ctx.outDir, "functions/__server.func", dependencyPath)
        );
        const functionTarget = await fsp.readlink(
          resolve(ctx.outDir, "functions/api/hello.func", dependencyPath)
        );
        expect(functionTarget).toBe(serverTarget);
      });

      it("should keep base __server.func without functionRules overrides", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "functions/__server.func/.vc-config.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(config.maxDuration).toBeUndefined();
        expect(config.handler).toBe("index.mjs");
      });

      it("should create queue consumer function directory with experimentalTriggers", async () => {
        const funcDir = resolve(ctx.outDir, "functions/_vercel/queues/consumer.func");
        const stat = await fsp.lstat(funcDir);
        expect(stat.isDirectory()).toBe(true);
        expect(stat.isSymbolicLink()).toBe(false);

        const config = await fsp
          .readFile(resolve(funcDir, ".vc-config.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(config.experimentalTriggers).toEqual([
          {
            type: "queue/v2beta",
            topic: "orders",
            retryAfterSeconds: 60,
            consumer: "__vercel_Squeues_Sconsumer",
          },
          {
            type: "queue/v2beta",
            topic: "notifications",
            initialDelaySeconds: 10,
            consumer: "__vercel_Squeues_Sconsumer",
          },
        ]);
        expect(config.handler).toBe("index.mjs");
      });

      it("should add queue consumer route in config.json", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        const routes = config.routes as { src: string; dest: string }[];
        const queueRoute = routes.find(
          (r) =>
            r.dest === "/_vercel/queues/consumer" &&
            r.src === routeToRegExp("/_vercel/queues/consumer").source
        );
        expect(queueRoute).toBeDefined();
      });

      it.skipIf(typeof WebSocket !== "function")(
        "should handle Vercel request context websocket upgrades",
        async () => {
          const entry = await import(resolve(ctx.outDir, "functions/__server.func/index.mjs")).then(
            (r) => r.default || r
          );

          await testVercelWebSocketUpgrade(async (req) => {
            const host = req.headers.host || "127.0.0.1";
            const webRequest = new Request(`http://${host}${req.url || "/"}`, {
              method: req.method,
              headers: req.headers as Record<string, string>,
            });
            await entry.fetch(webRequest, { waitUntil: () => {} });
          });
        }
      );
    }
  );
});

describe("nitro:preset:vercel:node", async () => {
  const ctx = await setupTest("vercel", {
    outDirSuffix: "-node",
    config: {
      features: { websocket: true },
      handlers: [
        {
          route: "/_ws",
          handler: resolve(presetFixturesDir, "websocket.ts"),
        },
        {
          route: "/_request-info",
          handler: resolve(presetFixturesDir, "request-info.ts"),
        },
      ],
      vercel: { entryFormat: "node", schedules: "private" },
    },
  });
  testNitro(
    ctx,
    async () => {
      const nodeHandler = await import(
        resolve(ctx.outDir, "functions/__server.func/index.mjs")
      ).then((r) => r.default || r);
      const fetchHandler = toFetchHandler(nodeHandler);
      return async ({ url, ...options }) => {
        const req = new Request(new URL(url, "https://example.com"), options);
        const res = await fetchHandler(req);
        return res;
      };
    },
    () => {
      it("should forward event.waitUntil to the Vercel request context", async () => {
        const nodeHandler = await import(
          resolve(ctx.outDir, "functions/__server.func/index.mjs")
        ).then((r) => r.default || r);

        const waitUntil = vi.fn();
        const prev = (globalThis as any)[VERCEL_REQUEST_CONTEXT];
        (globalThis as any)[VERCEL_REQUEST_CONTEXT] = { get: () => ({ waitUntil }) };
        try {
          const res = await toFetchHandler(nodeHandler)(
            new Request("https://example.com/wait-until")
          );
          expect(await res.text()).toBe("done");
        } finally {
          if (prev === undefined) {
            delete (globalThis as any)[VERCEL_REQUEST_CONTEXT];
          } else {
            (globalThis as any)[VERCEL_REQUEST_CONTEXT] = prev;
          }
        }

        expect(waitUntil).toHaveBeenCalled();
        expect(waitUntil.mock.calls[0][0]).toBeInstanceOf(Promise);
      });

      it.skipIf(isBun)("should resolve forwarded url and ip on a keep-alive socket", async () => {
        const nodeHandler = await import(
          resolve(ctx.outDir, "functions/__server.func/index.mjs")
        ).then((r) => r.default || r);

        const { Agent, request } = await import("node:http");
        const errors: unknown[] = [];
        const server = new Server((req, res) => {
          Promise.resolve(nodeHandler(req, res)).catch((error) => {
            errors.push(error);
            res.statusCode = 500;
            res.end();
          });
        });
        let connections = 0;
        server.on("connection", () => connections++);
        await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
        const { port } = server.address() as { port: number };
        const agent = new Agent({ keepAlive: true, maxSockets: 1 });
        const get = (ip: string) =>
          new Promise<{ status?: number; body: string }>((resolve, reject) => {
            const req = request(
              {
                agent,
                port,
                host: "127.0.0.1",
                path: "/_request-info?q=1",
                headers: {
                  "x-forwarded-for": ip,
                  "x-forwarded-proto": "https",
                  "x-forwarded-host": "app.vercel.app",
                },
              },
              (res) => {
                let body = "";
                res.setEncoding("utf8");
                res.on("data", (chunk) => (body += chunk));
                res.on("end", () => resolve({ status: res.statusCode, body }));
              }
            );
            req.on("error", reject);
            req.end();
          });
        try {
          for (const ip of ["203.0.113.1", "203.0.113.2", "203.0.113.3"]) {
            const res = await get(ip);
            expect(res.status).toBe(200);
            expect(JSON.parse(res.body)).toEqual({
              url: "https://app.vercel.app/_request-info?q=1",
              ip,
            });
          }
          expect(errors).toEqual([]);
          expect(connections).toBe(1);
        } finally {
          agent.destroy();
          await new Promise((r) => server.close(r));
        }
      });

      it("should emit vercel schedules instead of cron jobs", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(config.crons).toBeUndefined();
        expect(config.schedules).toEqual({
          test: { schedule: "* * * * *", function: "_vercel/tasks" },
        });
        expect(config.routes.some((r: { dest?: string }) => r.dest === "/_vercel/cron")).toBe(
          false
        );
        const funcConfig = await fsp
          .readFile(resolve(ctx.outDir, "functions/_vercel/tasks.func/.vc-config.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(funcConfig.experimentalTriggers).toEqual([{ type: "schedule/v1beta" }]);
        expect(funcConfig.environment).toMatchObject({ NITRO_VERCEL_SCHEDULES_FUNCTION: "1" });
      });

      it("should not route public requests to the private schedules function", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "config.json"), "utf8")
          .then((r) => JSON.parse(r));
        const routes = config.routes as { src?: string; dest?: string }[];
        expect(routes.some((r) => r.dest === "/_vercel/tasks")).toBe(false);
      });

      const dispatch = async () => {
        // `_vercel/tasks.func` is a copy of the same bundle, importing it too would share globals
        const nodeHandler = await import(
          resolve(ctx.outDir, "functions/__server.func/index.mjs")
        ).then((r) => r.default || r);
        return toFetchHandler(nodeHandler)(
          new Request("https://example.com/_vercel/tasks", {
            method: "POST",
            headers: {
              "ce-specversion": "1.0",
              "ce-type": "com.vercel.schedule.v1beta",
              "ce-source": "/schedule/default/test",
              "ce-id": "execution-1",
              "ce-vssscheduleid": "schedule-1",
              "ce-vssschedulename": "test",
              "ce-vssnamespace": "default",
              "ce-vssscheduledat": "2026-09-02T03:00:00.000Z",
              "ce-vssschedulesource": "static",
              "ce-vssexpression": "* * * * *",
            },
          })
        );
      };

      it("should not run tasks from forged dispatches to the public server function", async () => {
        const res = await dispatch();
        expect(res.status).toBe(404);
      });

      it("should run the task of a schedule dispatch in the private function", async () => {
        vi.stubEnv("NITRO_VERCEL_SCHEDULES_FUNCTION", "1");
        try {
          const res = await dispatch();
          expect(res.status).toBe(200);
          expect(await res.json()).toEqual({ success: true });
        } finally {
          vi.unstubAllEnvs();
        }
      });

      // Bun's `ServerResponse` writes to `req.socket` without an assigned socket, so the
      // emulated `204` of this harness ends up in the upgraded stream
      it.skipIf(isBun || typeof WebSocket !== "function")(
        "should handle Vercel request context websocket upgrades",
        async () => {
          const nodeHandler = await import(
            resolve(ctx.outDir, "functions/__server.func/index.mjs")
          ).then((r) => r.default || r);

          await testVercelWebSocketUpgrade(async (req) => {
            const { ServerResponse } = await import("node:http");
            const res = new ServerResponse(req);
            await nodeHandler(req, res);
          });
        }
      );
    }
  );
});

describe("nitro:preset:vercel:bun", async () => {
  const ctx = await setupTest("vercel", {
    outDirSuffix: "-bun",
    config: {
      preset: "vercel",
      vercel: {
        functions: {
          runtime: "bun1.x",
        },
      },
    },
  });

  it("should generate function config with bun runtime", async () => {
    const config = await fsp
      .readFile(resolve(ctx.outDir, "functions/__server.func/.vc-config.json"), "utf8")
      .then((r) => JSON.parse(r));
    expect(config).toMatchInlineSnapshot(`
      {
        "handler": "index.mjs",
        "launcherType": "Nodejs",
        "runtime": "bun1.x",
        "shouldAddHelpers": false,
        "shouldAddSourcemapSupport": true,
        "supportsResponseStreaming": true,
      }
    `);
  });
});

describe.skip("nitro:preset:vercel:bun-verceljson", async () => {
  const vercelJsonPath = join(fixtureDir, "vercel.json");

  const ctx = await setupTest("vercel", {
    outDirSuffix: "-bun-verceljson",
    config: {
      preset: "vercel",
    },
  });

  beforeAll(async () => {
    // Need to make sure vercel.json is created before setupTest is called
    await fsp.writeFile(vercelJsonPath, JSON.stringify({ bunVersion: "1.x" }));
  });

  afterAll(async () => {
    await fsp.unlink(vercelJsonPath).catch(() => {});
  });

  it("should detect bun runtime from vercel.json", async () => {
    const config = await fsp
      .readFile(resolve(ctx.outDir, "functions/__server.func/.vc-config.json"), "utf8")
      .then((r) => JSON.parse(r));
    expect(config).toMatchInlineSnapshot(`
      {
        "handler": "index.mjs",
        "launcherType": "Nodejs",
        "runtime": "bun1.x",
        "shouldAddHelpers": false,
        "supportsResponseStreaming": true,
      }
    `);
  });
});

async function testVercelWebSocketUpgrade(
  handleUpgrade: (req: IncomingMessage, socket: Socket, head: Buffer) => Promise<void>
) {
  const requestContextSymbol = Symbol.for("@vercel/request-context");
  const previousRequestContext = (globalThis as Record<symbol, unknown>)[requestContextSymbol];
  const server = new Server();

  server.on("upgrade", async (req, socket, head) => {
    (globalThis as Record<symbol, unknown>)[requestContextSymbol] = {
      get: () => ({
        upgradeWebSocket: () => ({ req, socket, head }),
      }),
    };

    try {
      await handleUpgrade(req, socket as any, head);
    } catch (error) {
      socket.destroy(error as Error);
    } finally {
      (globalThis as Record<symbol, unknown>)[requestContextSymbol] = previousRequestContext;
    }
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as { port: number }).port;

    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/_ws`);
        const timeout = setTimeout(() => {
          ws.close();
          reject(new Error("Timed out waiting for websocket message"));
        }, 5000);

        ws.addEventListener("message", (event) => {
          clearTimeout(timeout);
          ws.close();
          resolve(event.data);
        });
        ws.addEventListener("error", () => {
          clearTimeout(timeout);
          reject(new Error("WebSocket connection failed"));
        });
      })
    ).resolves.toBe("ready");
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    (globalThis as Record<symbol, unknown>)[requestContextSymbol] = previousRequestContext;
  }
}
