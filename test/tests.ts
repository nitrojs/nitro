import { promises as fsp } from "node:fs";
import { Server, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { formatDate } from "compatx";
import type { DateString } from "compatx";
import { defu } from "defu";
import destr from "destr";
import { fileURLToPath } from "mlly";
import {
  build,
  copyPublicAssets,
  createDevServer,
  createNitro,
  prepare,
  prerender,
} from "nitro/builder";
import type { Nitro, NitroConfig } from "nitro/types";
import { dirname, join, resolve } from "pathe";
import { isBun, isWindows } from "std-env";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

export interface Context {
  preset: string;
  nitro?: Nitro;
  rootDir: string;
  outDir: string;
  fetch: (url: string, opts?: RequestInit) => Promise<any>;
  server?: { url: string; close: () => Promise<void> };
  isDev: boolean;
  isWorker: boolean;
  isLambda: boolean;
  env: Record<string, string>;
  lambdaV1?: boolean;
  // [key: string]: unknown;
}

// https://github.com/nitrojs/nitro/pull/1240
export const describeIf = (condition: boolean, title: string, factory: () => any) =>
  condition
    ? describe(title, factory)
    : describe(title, () => {
        it.skip("skipped", () => {
          // Ignore
        });
      });

export const fixtureDir = fileURLToPath(new URL("fixture", import.meta.url).href);

export const getPresetTmpDir = (preset: string) => {
  if (preset.startsWith("cloudflare")) {
    return fileURLToPath(new URL(`.tmp/${preset}`, import.meta.url) as any /* remove me */);
  }

  return resolve(process.env.NITRO_TEST_TMP_DIR || join(tmpdir(), "nitro-tests"), preset);
};

export async function setupTest(
  preset: string,
  opts: {
    config?: NitroConfig;
    compatibilityDate?: DateString;
    outDirSuffix?: string;
  } = {}
) {
  const presetTmpDir = getPresetTmpDir(preset + (opts.outDirSuffix || ""));

  await fsp.rm(presetTmpDir, { recursive: true }).catch(() => {
    // Ignore
  });
  await fsp.mkdir(presetTmpDir, { recursive: true });

  const ctx: Context = {
    preset,
    isDev: preset === "nitro-dev",
    isWorker: [
      "cloudflare-worker",
      "cloudflare-module",
      "cloudflare-module-legacy",
      "cloudflare-pages",
      "netlify-edge",
      "zephyr",
    ].includes(preset),
    isLambda: ["aws-lambda", "netlify-legacy"].includes(preset),
    rootDir: fixtureDir,
    outDir: resolve(fixtureDir, presetTmpDir, ".output"),
    env: {
      NITRO_HELLO: "world",
      CUSTOM_HELLO_THERE: "general",
      SECRET: "secret",
      APP_DOMAIN: "test.com",
      NITRO_DYNAMIC: "from-env",
    },
    fetch: (url, opts) =>
      fetch(new URL(url, ctx.server!.url), {
        redirect: "manual",
        ...(opts as any),
      }),
  };

  // Set environment variables for process compatible presets
  for (const [name, value] of Object.entries(ctx.env)) {
    process.env[name] = value;
  }

  const config = defu(opts.config, {
    preset: ctx.preset,
    dev: ctx.isDev,
    rootDir: ctx.rootDir,
    runtimeConfig: {
      nitro: {
        envPrefix: "CUSTOM_",
      },
      hello: "",
      helloThere: "",
    },
    buildDir: resolve(fixtureDir, presetTmpDir, ".nitro"),
    serveStatic: !ctx.isDev && !ctx.isWorker,
    output: {
      dir: ctx.outDir,
    },
  });
  const nitro = (ctx.nitro = await createNitro(config, {
    compatibilityDate: opts.compatibilityDate || formatDate(new Date()),
  }));

  // Isolate the default sqlite database per preset build (defaults to `<cwd>/.data/db.sqlite`),
  // otherwise parallel test files race on the same file ("database is locked").
  const defaultDatabase = nitro.options.database?.default;
  if (defaultDatabase?.connector === "sqlite" && !defaultDatabase.options?.path) {
    defaultDatabase.options = {
      ...defaultDatabase.options,
      path: resolve(presetTmpDir, ".data/db.sqlite"),
    };
  }

  if (ctx.isDev) {
    // Setup development server
    const devServer = createDevServer(ctx.nitro);
    const server = await devServer.listen({ port: 0, hostname: "127.0.0.1" }).ready();
    ctx.server = {
      url: server.url!,
      close: () => server.close(),
    };
    await prepare(ctx.nitro);
    const ready = new Promise<void>((resolve) => {
      ctx.nitro!.hooks.hook("dev:reload", () => resolve());
    });
    await build(ctx.nitro);
    await ready;
  } else {
    // Production build
    await prepare(nitro);
    await copyPublicAssets(nitro);
    await prerender(nitro);
    await build(nitro);
  }

  afterAll(async () => {
    if (ctx.server) {
      await ctx.server.close();
    }
    if (ctx.nitro) {
      await ctx.nitro.close();
    }
  });

  return ctx;
}

export async function startServer(ctx: Context, handle: RequestListener) {
  const server = new Server(handle);
  await new Promise<void>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, () => resolve());
  });
  const port = (server.address() as any).port;
  ctx.server = {
    url: `http://localhost:${port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) return reject(err);
          resolve();
        });
      }),
  };
}

type TestHandlerResult = {
  data: any;
  status: number;
  statusText?: string;
  headers: Record<string, string | string[]>;
};
type TestHandler = (options: any) => Promise<TestHandlerResult | Response>;

// Unique cache keys: some preset tests run several suites against the same in-memory cache
let serverTimingCacheKey = 0;

export function testNitro(
  ctx: Context,
  getHandler: () => TestHandler | Promise<TestHandler>,
  additionalTests?: (
    ctx: Context,
    callHandler: (options: any) => Promise<TestHandlerResult>
  ) => void
) {
  let _handler: TestHandler;

  async function callHandler(
    options: any,
    callOpts: { binary?: boolean } = {}
  ): Promise<TestHandlerResult> {
    const result = await _handler(options);
    if (
      !(result instanceof Response) &&
      !["Response", "_Response"].includes(result.constructor.name)
    ) {
      throw new TypeError("Expected Response");
    }

    const headers: Record<string, string | string[]> = {};
    for (const [key, value] of (result as Response).headers.entries()) {
      if (headers[key]) {
        if (!Array.isArray(headers[key])) {
          headers[key] = [headers[key] as string];
        }
        if (Array.isArray(value)) {
          (headers[key] as string[]).push(...value);
        } else {
          (headers[key] as string[]).push(value);
        }
      } else {
        headers[key] = value;
      }
    }
    headers["set-cookie"] = (result as Response).headers.getSetCookie();
    if (headers["set-cookie"].length === 0) {
      delete headers["set-cookie"];
    }

    return {
      data: callOpts.binary
        ? Buffer.from(await (result as Response).arrayBuffer())
        : destr(await (result as Response).text()),
      status: result.status,
      statusText: result.statusText,
      headers,
    };
  }

  beforeAll(async () => {
    _handler = await getHandler();
  }, 25_000);

  it("Server entry works", async () => {
    const { data, headers } = await callHandler({ url: "/" });
    expect(data).toBe("server entry works!");
    expect(headers["x-test"]).toBe("test");
    expect(headers["server-timing"]).toMatch(/^total;dur=[\d.]+$/);
  });

  it("async plugins are awaited before handling requests", async () => {
    const { headers } = await callHandler({ url: "/" });
    expect(headers["x-async-plugin"]).toBe("async plugin works!");
  });

  it("server entry middleware and plugins are not passed to srvx", async () => {
    const { data, headers } = await callHandler({ url: "/srvx-middleware" });
    expect(data).not.toBe("server entry middleware works!");
    expect(headers["x-srvx-plugin"]).toBeUndefined();
  });

  it("global Response is srvx FastResponse in Node.js", async () => {
    const { data, headers } = await callHandler({ url: "/fast-response" });
    expect(data).toBe("fast response");
    expect(headers["x-init"]).toBe("1");
    expect(JSON.parse(headers["x-fast-response"] as string)).toEqual({
      // srvx `FastResponse` is the native `Response` outside of Node.js
      fast:
        ctx.nitro!.options.node &&
        !["bun", "deno-server", "standard"].includes(ctx.preset) &&
        !ctx.nitro!.options.exportConditions?.includes("bun"),
      statics: true,
      subclass: true,
    });
  });

  // On Bun, the dev worker closes the socket and the dev proxy responds with 500 instead of 413
  // https://github.com/unjs/env-runner/issues/97
  it.runIf(["bun", "deno-server", "nitro-dev"].includes(ctx.preset) && !(ctx.isDev && isBun))(
    "Server entry options are passed to srvx",
    async () => {
      const small = await callHandler({
        url: "/api/body-size",
        method: "POST",
        body: "x".repeat(1024),
      });
      expect(small.data).toEqual({ length: 1024 });
      const large = await callHandler({
        url: "/api/body-size",
        method: "POST",
        body: "x".repeat(128 * 1024),
      });
      expect(large.status).toBe(413);
    }
  );

  it("middleware runs in order: route rules, global, routed, then the route handler", async () => {
    const { data, headers } = await callHandler({ url: "/api/middleware-order" });
    // `rules` is recorded by the global middleware when `event.context.routeRules`
    // is already populated, i.e. route rules resolved before it ran.
    expect(data).toEqual(["rules", "global", "routed"]);
    expect(headers["x-test"]).toBe("test");
  });

  it("routed middleware receive the matched route params", async () => {
    const { data } = await callHandler({ url: "/api/middleware-params/123" });
    expect(data).toEqual({ middlewareParams: { id: "123" } });
  });

  it("global middleware runs before cached (`swr`) route handlers", async () => {
    const url = "/rules/swr/middleware-order";
    // miss, then hits: the middleware must run each time, and the header it
    // sets must not be stored in the shared cache entry
    const miss = await callHandler({ url, headers: { "x-echo": "a" } });
    expect(miss.data).toEqual(["rules", "global", "routed"]);
    expect(miss.headers["x-echo"]).toBe("a");
    const hit = await callHandler({ url, headers: { "x-echo": "b" } });
    expect(hit.data).toEqual(["rules", "global", "routed"]);
    expect(hit.headers["x-echo"]).toBe("b");
    const anonymous = await callHandler({ url });
    expect(anonymous.headers["x-echo"]).toBeUndefined();
  });

  it("global and routed middleware run for non-GET requests to cached (`swr`) routes", async () => {
    const { data } = await callHandler({ url: "/rules/swr/middleware-order", method: "POST" });
    expect(data).toEqual(["rules", "global", "routed"]);
  });

  it("keeps middleware headers out of `defineCachedHandler` cache entries", async () => {
    const url = "/api/cached-middleware";
    const miss = await callHandler({ url, headers: { "x-echo": "a" } });
    expect(miss.data).toBe("cached");
    expect(miss.headers["x-echo"]).toBe("a");
    const hit = await callHandler({ url, headers: { "x-echo": "b" } });
    expect(hit.headers["x-echo"]).toBe("b");
    const anonymous = await callHandler({ url });
    expect(anonymous.headers["x-echo"]).toBeUndefined();
  });

  it("API Works", async () => {
    const { data: helloData } = await callHandler({ url: "/api/hello" });
    expect(helloData).to.toMatchObject({ message: "Hello API" });

    if (ctx.nitro?.options.serveStatic) {
      // /api/hey is expected to be prerendered
      const { data: heyData } = await callHandler({ url: "/api/hey" });
      expect(heyData).to.have.string("Hey API");
    }

    const { data: kebabData } = await callHandler({ url: "/api/kebab" });
    expect(kebabData).to.have.string("hello-world");

    const { data: paramsData } = await callHandler({
      url: "/api/param/test_param",
    });
    expect(paramsData).toBe("test_param");

    const { data: paramsData2 } = await callHandler({
      url: "/api/wildcard/foo/bar/baz",
    });
    expect(paramsData2).toBe("foo/bar/baz");
  });

  it("named catch-all route matches its base path", async () => {
    const base = await callHandler({ url: "/api/catch-all" });
    expect(base.status).toBe(200);
    expect(base.data).toEqual({ route: "catch-all", params: {} });

    const slash = await callHandler({ url: "/api/catch-all/" });
    expect(slash.status).toBe(200);
    expect(slash.data).toEqual({ route: "catch-all", params: { slug: "" } });

    const { data: deep } = await callHandler({ url: "/api/catch-all/foo/bar" });
    expect(deep).toEqual({ route: "catch-all", params: { slug: "foo/bar" } });

    for (const url of ["/api/catch-all-index", "/api/catch-all-index/"]) {
      const { data } = await callHandler({ url });
      expect(data, url).toMatchObject({ route: "index" });
    }
    const { data: deepIndex } = await callHandler({ url: "/api/catch-all-index/foo" });
    expect(deepIndex).toEqual({ route: "catch-all", params: { slug: "foo" } });
  });

  it("group routes", async () => {
    const { status } = await callHandler({ url: "/route-group" });
    expect(status).toBe(200);
    const { status: apiStatus } = await callHandler({
      url: "/route-group",
    });
    expect(apiStatus).toBe(200);
  });

  it("matches router syntax in file names literally", async () => {
    const { status, data } = await callHandler({ url: "/literal(v1)+" });
    expect(status).toBe(200);
    expect(data).toBe("literal");
    expect((await callHandler({ url: "/literalv1" })).status).toBe(404);
  });

  it("serves HTTP requests to a path shared with a `.ws` route", async () => {
    const { status, data } = await callHandler({ url: "/ws-shared" });
    expect(status).toBe(200);
    expect(data).toBe("http");
  });

  it("Handle 404 not found", async () => {
    const res = await callHandler({ url: "/api/not-found" });
    expect(res.status).toBe(404);
  });

  it("Virtual route", async () => {
    const res = await callHandler({ url: "/virtual" });
    expect(res.status).toBe(200);
    expect(res.data).toBe("Hello from virtual entry!");
  });

  it("applies `buildPlugins`", async () => {
    const res = await callHandler({ url: "/build-plugins" });
    expect(res.data).toEqual({ message: "Hello from build plugin!", transform: "transformed" });
  });

  // TODO
  it.todo("Handle 405 method not allowed", async () => {
    const res = await callHandler({ url: "/api/upload" });
    expect(res.status).toBe(405);
  });

  it("handles route rules - redirects", async () => {
    const base = await callHandler({ url: "/rules/redirect" });
    expect(base.status).toBe(307);
    expect(base.headers.location).toBe("/base");

    const obj = await callHandler({ url: "/rules/redirect/obj" });
    expect(obj.status).toBe(308);
    expect(obj.headers.location).toBe("https://nitro.build/");

    const wildcard = await callHandler({
      url: "/rules/redirect/wildcard/nuxt",
    });
    expect(wildcard.status).toBe(307);
    expect(wildcard.headers.location).toBe("https://nitro.build/nuxt");

    // Regression test for GHSA-9phm-9p8f-hw5m: a leading `//` after the
    // wildcard prefix must not be forwarded as a protocol-relative URL.
    const legacy = await callHandler({
      url: "/rules/redirect/legacy//evil.com",
    });
    expect(legacy.status).toBe(307);
    expect(legacy.headers.location).not.toMatch(/^\/\//);
    expect(legacy.headers.location).toBe("/evil.com");
  });

  it("binary response", async () => {
    const { data } = await callHandler({ url: "/icon.png" }, { binary: true });
    // Check if buffer is a png
    function isBufferPng(buffer: Buffer) {
      return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    }
    expect(isBufferPng(data)).toBe(true);
  });

  it.skipIf(
    // TODO: srvx reverse-compat bug with streaming?
    ctx.preset === "vercel" && ctx.nitro?.options.vercel?.entryFormat === "node"
  )("render JSX", async () => {
    const { data } = await callHandler({ url: "/jsx" });
    expect(data).toMatch(/<h1 class="test".*>Hello JSX!<\/h1>/);
  });

  it("replace", async () => {
    const { data } = await callHandler({ url: "/replace" });
    expect(data).toMatchObject({ window: false });
  });

  it.runIf(ctx.nitro?.options.serveStatic)("handles custom Vary header", async () => {
    // These assets have no compressed copies, so their response does not depend on `Accept-Encoding`
    for (const url of ["/foo.css", "/foo.js"]) {
      for (const acceptEncoding of ["gzip", ""]) {
        const { headers } = await callHandler({
          url,
          headers: { "Accept-Encoding": acceptEncoding },
        });
        if (headers["vary"]) {
          expect(headers["vary"]).toBe("Origin");
        }
      }
    }
  });

  it("handles route rules - headers", async () => {
    const { headers } = await callHandler({ url: "/rules/headers" });
    expect(headers["cache-control"]).toBe("s-maxage=60");
  });

  it("handles route rules - cors", async () => {
    // `cors: true` is handled by h3's `handleCors` (via `h3/rules`). On a
    // simple (non-preflight) request it sets permissive origin/methods/expose
    // headers; `access-control-allow-headers` / `access-control-max-age` are
    // preflight-only and answered on the `OPTIONS` preflight instead.
    const expectedHeaders = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET",
      "access-control-expose-headers": "*",
    };
    const { headers } = await callHandler({ url: "/rules/cors" });
    expect(headers).toMatchObject(expectedHeaders);
  });

  it("applies a single-wildcard rule to an encoded separator", async () => {
    // h3 serves the `/single-headers/[id]` handler on the raw path, so a rule it
    // matches there (`/single-headers/*`) must still apply for
    // `/single-headers/a%2fb` even though it canonicalizes to two segments —
    // canonicalization must not drop rules off the path that is actually served.
    const { status, headers } = await callHandler({
      url: "/single-headers/a%2fb",
    });
    expect(status).toBe(200);
    expect(headers["x-single"]).toBe("single");
  });

  describe("handles route rules - method scoped", () => {
    // `"POST /rules/method-scoped/**"` enables CORS for POST requests only;
    // other methods fall through unaffected.
    it("does not apply the POST-scoped rule to other methods", async () => {
      const { status, headers } = await callHandler({ url: "/rules/method-scoped/page" });
      expect(status).toBe(200);
      expect(headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("applies the POST-scoped rule to matching requests", async () => {
      const { status, headers } = await callHandler({
        url: "/rules/method-scoped/page",
        method: "POST",
      });
      expect(status).toBe(200);
      expect(headers["access-control-allow-origin"]).toBe("*");
    });

    it("applies a GET-scoped redirect to GET requests only", async () => {
      const get = await callHandler({ url: "/rules/method-scoped/redirect" });
      expect(get.status).toBe(307);
      expect(get.headers.location).toBe("/base");

      const post = await callHandler({ url: "/rules/method-scoped/redirect", method: "POST" });
      expect(post.status).toBe(200);
      expect(post.data).toBe("/rules/method-scoped/redirect");
      expect(post.headers.location).toBeUndefined();
    });
  });

  it("handles route rules - allowing overriding", async () => {
    const override = await callHandler({ url: "/rules/nested/override" });
    expect(override.headers.location).toBe("/other");
    expect(override.headers["x-test"]).toBe("test");

    const base = await callHandler({ url: "/rules/nested/base" });
    expect(base.headers.location).toBe("/base");
    expect(base.headers["x-test"]).toBe("test");
  });

  it.skipIf(
    // TODO!
    ctx.preset === "vercel" && ctx.nitro?.options.vercel?.entryFormat === "node" && isWindows
  )("handles custom server assets", async () => {
    const { data: html, status: htmlStatus } = await callHandler({
      url: "/file?filename=index.html",
    });
    expect(htmlStatus).toBe(200);
    expect(html).toContain("<h1>nitro is amazing!</h1>");

    const { data: txtFile, status: txtStatus } = await callHandler({
      url: "/file?filename=test.txt",
    });
    expect(txtStatus).toBe(200);
    expect(txtFile).toContain("this is an asset from a text file from nitro");

    const { data: mdFile, status: mdStatus } = await callHandler({
      url: "/assets/md",
    });
    expect(mdStatus).toBe(200);
    expect(mdFile).toContain("# Hello world");
  });

  it.skipIf(ctx.isWorker)(
    "emits files referenced with `new URL(..., import.meta.url)`",
    async () => {
      const { data, status } = await callHandler({ url: "/asset-url" });
      expect(status).toBe(200);
      expect(data.file).toMatch(/^test-.+\.txt$/);
      expect(data.text).toContain("this is an asset from a text file from nitro");
      expect(data.same).toBe(true);
      expect(data.source).toBe('new URL("../files/test.txt", import.meta.url)');
    }
  );

  if (ctx.nitro!.options.serveStatic) {
    it("serve static asset /favicon.ico", async () => {
      const { status, headers } = await callHandler({ url: "/favicon.ico" });
      expect(status).toBe(200);
      expect(headers.etag).toBeDefined();
      expect(headers["content-type"]).toBe("image/vnd.microsoft.icon");
    });

    it("serve static asset with a percent sign in its name", async () => {
      const { status, data } = await callHandler({ url: "/100%25.txt" });
      expect(status).toBe(200);
      expect(data).toContain("one hundred percent");
      const nested = await callHandler({ url: "/space%20dir/one%20hundred%25.txt" });
      expect(nested.status).toBe(200);
      expect(nested.data).toContain("percent in a folder with an escape");
    });

    it("serve static asset /build/test.txt", async () => {
      const { status, headers } = await callHandler({ url: "/build/test.txt" });
      expect(status).toBe(200);
      expect(headers.etag).toBe('"7~I4156aMOoaSji9eQRaJ6UwIW9LSWl97AkWQCjw46YrE"');
      expect(headers["content-type"]).toBe("text/plain; charset=utf-8");
    });

    it("serves byte ranges of static assets", async () => {
      const file = await fsp.readFile(resolve(fixtureDir, "public/favicon.ico"));
      const size = file.length;
      const fetchRange = (range: string) =>
        callHandler({ url: "/favicon.ico", headers: { Range: range } }, { binary: true });

      for (const [range, start, end] of [
        ["bytes=0-99", 0, 99],
        ["bytes=-10", size - 10, size - 1],
        [`bytes=${size - 20}-`, size - 20, size - 1],
      ] as const) {
        const { status, headers, data } = await fetchRange(range);
        expect(status).toBe(206);
        expect(headers["accept-ranges"]).toBe("bytes");
        expect(headers["content-range"]).toBe(`bytes ${start}-${end}/${size}`);
        // Bun sends streamed bodies chunked, without `Content-Length`
        if (ctx.preset !== "bun") {
          expect(headers["content-length"]).toBe(String(end - start + 1));
        }
        expect(data).toEqual(file.subarray(start, end + 1));
      }

      const unsatisfiable = await fetchRange(`bytes=${size}-`);
      expect(unsatisfiable.status).toBe(416);
      expect(unsatisfiable.headers["content-range"]).toBe(`bytes */${size}`);

      const full = await callHandler({ url: "/favicon.ico" }, { binary: true });
      expect(full.status).toBe(200);
      expect(full.headers["content-length"]).toBe(String(size));
      expect(full.data).toEqual(file);
    });

    it("evaluates conditional requests for static assets", async () => {
      const url = "/build/test.txt";
      const { headers } = await callHandler({ url });
      const etag = headers.etag as string;
      const lastModified = headers["last-modified"] as string;
      const before = new Date(Date.parse(lastModified) - 1000).toUTCString();
      const after = new Date(Date.parse(lastModified) + 1000).toUTCString();
      const statusOf = async (headers: Record<string, string>) =>
        (await callHandler({ url, headers })).status;

      const notModified = await callHandler({ url, headers: { "If-None-Match": etag } });
      expect(notModified.status).toBe(304);
      expect(notModified.headers.etag).toBe(etag);
      expect(await statusOf({ "If-None-Match": `"stale", W/${etag}` })).toBe(304);
      expect(await statusOf({ "If-None-Match": "*" })).toBe(304);
      expect(await statusOf({ "If-Modified-Since": lastModified })).toBe(304);
      expect(await statusOf({ "If-Modified-Since": before })).toBe(200);
      // `If-Modified-Since` is ignored when `If-None-Match` is present (RFC 9110 13.1.3)
      expect(await statusOf({ "If-None-Match": '"stale"', "If-Modified-Since": after })).toBe(200);

      expect(await statusOf({ "If-Match": etag })).toBe(200);
      expect(await statusOf({ "If-Match": "*" })).toBe(200);
      const failed = await callHandler({ url, headers: { "If-Match": '"stale"' } });
      expect(failed.status).toBe(412);
      expect(failed.headers["cache-control"]).toBe("no-store");
      // `If-Match` needs a strong comparison (RFC 9110 13.1.1)
      expect(await statusOf({ "If-Match": `W/${etag}` })).toBe(412);
      expect(await statusOf({ "If-Unmodified-Since": lastModified })).toBe(200);
      expect(await statusOf({ "If-Unmodified-Since": before })).toBe(412);
      // `If-Unmodified-Since` is ignored when `If-Match` is present (RFC 9110 13.1.4)
      expect(await statusOf({ "If-Match": etag, "If-Unmodified-Since": before })).toBe(200);
      expect(await statusOf({ "If-Match": '"stale"', Range: "bytes=0-1" })).toBe(412);
    });

    it("serves compressed static assets whole for byte range requests", async () => {
      const { status, headers } = await callHandler({
        url: "/_openapi.json",
        headers: { "Accept-Encoding": "br", Range: "bytes=0-9" },
      });
      expect(status).toBe(200);
      expect(headers["content-encoding"]).toBe("br");
      expect(headers["content-range"]).toBeUndefined();
      expect(headers["accept-ranges"]).toBeUndefined();
    });

    // Selection depends on `Accept-Encoding` whatever the request sent (RFC 9110 12.5.5)
    it.each(["br", "gzip;q=0", ""])(
      "varies compressed static assets on Accept-Encoding (%j)",
      async (acceptEncoding) => {
        const { status, headers } = await callHandler({
          url: "/_openapi.json",
          headers: { "Accept-Encoding": acceptEncoding },
        });
        expect(status).toBe(200);
        expect(headers["vary"]).toContain("Accept-Encoding");
      }
    );

    it.runIf(ctx.nitro!.options.prerender.autoSubfolderIndex)(
      "serves a directory index for its directory path",
      async () => {
        for (const url of ["/prerender", "/prerender/"]) {
          const { status, headers } = await callHandler({ url });
          expect(status).toBe(200);
          expect(headers["last-modified"]).toBeDefined();
        }
      }
    );

    it("serve static asset via internal fetch", async () => {
      const { data } = await callHandler({ url: "/fetch-public-asset" });
      expect(data.status).toBe(200);
      expect(data.body).toBe("Works!\n");
    });

    it("stores content-type for prerendered routes", async () => {
      const { data, headers } = await callHandler({
        url: "/api/param/prerender4",
      });
      expect(data).toBe("prerender4");
      expect(headers["content-type"]).toBe("text/plain; custom");
    });
  }

  it("shows 404 for /build/non-file", async () => {
    const { status, headers } = await callHandler({ url: "/build/non-file" });
    expect(status).toBe(404);
    // The dev server serves public asset dirs itself, without route rules
    if (!ctx.isDev) {
      expect(headers["cache-control"]).toBe("no-store");
    }
  });

  it("resolves utils from server/utils", async () => {
    const res = await callHandler({ url: "/imports" });
    expect(res.data).toMatchObject({
      testUtil: 123,
      testNestedUtil: 1234 + 12_345,
    });
  });

  it.skipIf(ctx.preset === "deno-server")("resolve module version conflicts", async () => {
    const { data } = await callHandler({ url: "/modules" });
    expect(data).toMatchObject({
      depA: "@fixture/nitro-lib@1.0.0+@fixture/nested-lib@1.0.0",
      depB: "@fixture/nitro-lib@2.0.1+@fixture/nested-lib@2.0.1",
      depLib: "@fixture/nitro-lib@2.0.0+@fixture/nested-lib@2.0.0",
      subpathLib: "@fixture/nitro-lib@2.0.0",
      extraUtils: "@fixture/nitro-utils/extra",
      cjsRequirer: "@fixture/nitro-native-mock",
      bundledDep: "@fixture/nitro-lib@3.0.0",
      cjsNestedRequirer: "@fixture/nitro-lib@4.0.0",
      cjsShadowedRequirer: "@fixture/nitro-lib@5.0.0",
    });
  });

  it("inlines bundler-only ESM in packages without `type: module`", async () => {
    const { data } = await callHandler({ url: "/bundler-esm" });
    expect(data).toBe("@fixture/nitro-bundler-esm");
  });

  it("requires builtins from bundled CommonJS", async () => {
    const { data } = await callHandler({ url: "/cjs-builtins" });
    expect(data).toBe("ok");
  });

  it("externalizes a traced package's root export by its bare name", async () => {
    const { data } = await callHandler({ url: "/traced-root-export" });
    expect(data).toBe("@fixture/nitro-root-export");
  });

  it("useKV (with base)", { retry: 5 }, async () => {
    const putRes = await callHandler({
      url: "/api/storage/item?key=test:hello",
      method: "PUT",
      body: `"world"`,
    });
    expect(putRes.data).toBe("world");

    expect(
      (
        await callHandler({
          url: "/api/storage/item?key=:",
        })
      ).data
    ).toMatchObject(["test:hello"]);

    expect(
      (
        await callHandler({
          url: "/api/storage/item?base=test&key=:",
        })
      ).data
    ).toMatchObject(["hello"]);

    expect(
      (
        await callHandler({
          url: "/api/storage/item?base=test&key=hello",
        })
      ).data
    ).toBe("world");

    expect((await callHandler({ url: "/api/storage/legacy?base=test&key=hello" })).data).toBe(
      "world"
    );
  });

  it("expands env placeholders in kv mount options at runtime", async () => {
    const { data } = await callHandler({ url: "/api/storage/env" });
    expect(data).toEqual({ base: "https://test.com", fallback: "fallback" });
  });

  if (additionalTests) {
    additionalTests(ctx, callHandler);
  }

  it("runtime proxy", async () => {
    const { data } = await callHandler({
      url: "/api/proxy?foo=bar",
      headers: {
        "x-test": "foobar",
      },
    });
    expect(data.url).toBe("/api/echo?foo=bar");
    if (!(ctx.preset === "vercel" && ctx.nitro?.options.vercel?.entryFormat === "node")) {
      // TODO: Investigate why headers are missing in this case
      expect(data.headers["x-test"]).toBe("foobar");
    }
  });

  it("runtime proxy collapses leading slashes after wildcard prefix", async () => {
    // Regression test for GHSA-9phm-9p8f-hw5m: a leading `//` after the
    // wildcard prefix must not be forwarded verbatim to the upstream.
    const { data } = await callHandler({
      url: "/rules/proxy/legacy//evil.com",
    });
    expect(data).toBe("evil.com");
  });

  it("runtime proxy keeps an encoded separator opaque for the upstream", async () => {
    // Regression: an opaque `%2f` inside a segment is a single path segment for
    // the in-scope request and must be forwarded encoded — not decoded into a
    // real separator (which would change the resource the upstream resolves).
    const { data } = await callHandler({
      url: "/rules/proxy/legacy/a%2fb",
    });
    expect(data).toBe("a%2fb");
  });

  it("external proxy", async () => {
    const { data, headers, status } = await callHandler({
      url: "/cdn/npm/bootstrap@5.3.8/dist/js/bootstrap.min.js",
    });
    expect(status).toBe(200);
    expect(headers["etag"]).toMatch(/W\/".+"/);
    expect(data).toContain("Bootstrap");
  });

  it.skipIf(ctx.preset === "bun" /* TODO */)("stream", async () => {
    const { data } = await callHandler({
      url: "/stream",
    });
    expect(data).toBe("nitroisawesome");
  });

  it("config", async () => {
    const { data } = await callHandler({
      url: "/config",
    });
    expect(data).toMatchObject({
      runtimeConfig: {
        dynamic: "from-env",
        url: "https://test.com",
        app: {
          baseURL: "/",
        },
      },
      sharedRuntimeConfig: {
        dynamic: ctx.preset === "cloudflare-module-legacy" ? "initial" : "from-env",
        // url: "https://test.com",
        app: {
          baseURL: "/",
        },
      },
    });
  });

  it("static build flags", async () => {
    const { data } = await callHandler({ url: "/static-flags" });
    expect(data).toMatchObject({
      dev: ctx.isDev,
      envName: ctx.isDev ? "development" : "production",
      preset: ctx.preset,
      prerender: false,
      nitro: true,
      server: true,
      client: false,
      baseURL: "/",
      _asyncContext: true,
      _tasks: true,
    });
  });

  it("event.waitUntil", async () => {
    const res = await callHandler({ url: "/wait-until" });
    expect(res.data).toBe("done");
  });

  describe("ignore", () => {
    it("server routes should be ignored", async () => {
      expect((await callHandler({ url: "/api/_ignored" })).status).toBe(404);
      expect((await callHandler({ url: "/_ignored" })).status).toBe(404);
    });

    it.skipIf(ctx.isWorker || ctx.isDev)("public files should be ignored", async () => {
      expect((await callHandler({ url: "/_ignored.txt" })).status).toBe(404);
      expect((await callHandler({ url: "/favicon.ico" })).status).toBe(200);
    });
  });

  describe("headers", () => {
    it("handles headers correctly", async () => {
      const { headers } = await callHandler({ url: "/api/headers" });
      expect(headers["x-foo"]).toBe("bar");
      expect(headers["x-array"]).toMatch(/^foo,\s?bar$/);
      const expectedCookies: string | string[] = [
        "foo=bar",
        "bar=baz",
        "test=value; Path=/",
        "test2=value; Path=/",
      ];
      expect(headers["set-cookie"]).toMatchObject(expectedCookies);
    });
  });

  describe("errors", () => {
    it("captures errors", async () => {
      await callHandler({ url: "/errors/throw" });
      const { data } = await callHandler({ url: "/errors/captured" });
      const allErrorMessages = (data.allErrors || []).map((entry: any) => entry.message);
      expect(allErrorMessages).to.includes("Handled error");
    });

    it.skipIf(
      !ctx.nitro!.options.node ||
        // TODO: Investigate
        ctx.preset === "bun" ||
        ctx.preset === "deno-server" ||
        ctx.preset === "nitro-dev"
    )("sourcemap works", async () => {
      const { data } = await callHandler({ url: "/errors/stack" });
      // Mapped through the `transform` hook of `fixture:sourcemap` (adding lines). Bun has no
      // input source maps, so `transform` hooks do not update them with the `bun` builder.
      const line = ctx.nitro!.options.builder === "bun" ? "" : ":3:";
      expect(data.stack).toMatch(`test/fixture/server/routes/errors/stack.ts${line}`);
    });

    it.skipIf(
      ctx.isDev ||
        ctx.nitro!.options.static ||
        // TODO: `__vite-optional-peer-dep:*` sources of Vite
        ctx.nitro!.options.builder === "vite"
    )("sourcemaps only reference existing files or virtual modules", async () => {
      const serverDir = ctx.nitro!.options.output.serverDir;
      const files = await fsp.readdir(serverDir, { recursive: true });
      const missing: string[] = [];
      for (const file of files.filter((file) => file.endsWith(".map"))) {
        const map = JSON.parse(await fsp.readFile(join(serverDir, file), "utf8"));
        for (const [index, source] of (map.sources as string[]).entries()) {
          if (!source || /^(?:virtual:|\0)/.test(source) || map.sourcesContent?.[index] != null) {
            continue;
          }
          const path = resolve(serverDir, dirname(file), source);
          if (!(await fsp.stat(path).catch(() => undefined))) {
            missing.push(`${file}: ${source}`);
          }
        }
      }
      expect(missing).toEqual([]);
    });

    for (const errorType of ["handled", "unhandled"]) {
      it(`applies event.res.errHeaders (${errorType})`, async () => {
        const consoleErrorMock = vi.spyOn(console, "error").mockImplementation(() => {});
        let res;
        try {
          res = await callHandler({
            url: `/errors/err-headers?${errorType}`,
            headers: { Accept: "application/json" },
          });
        } finally {
          consoleErrorMock.mockRestore();
        }
        expect(res.status).toBe(errorType === "handled" ? 403 : 500);
        expect(res.headers["x-err-header"]).toBe("err-value");
        expect(res.headers["set-cookie"]).toMatchObject(["err=1; Path=/"]);
        expect(res.headers["x-success-only"]).toBeUndefined();
      });
    }

    for (const errorAction of ["throw", "return"]) {
      it(`handled errors (${errorAction})`, async () => {
        const res = await callHandler({ url: `/errors/throw?handled&action=${errorAction}` });
        expect(res).toMatchObject({
          status: 503,
          // Bun.serve (also behind the dev server on Bun) drops custom status text: https://github.com/oven-sh/bun/issues/13817
          statusText:
            /deno|bun/.test(ctx.preset) || (ctx.isDev && isBun)
              ? "Service Unavailable"
              : /aws/.test(ctx.preset)
                ? ""
                : "Custom Status Text",
          headers: {
            "content-type": "application/json; charset=utf-8",
            "x-custom-error": "custom-value",
          },
          data: {
            error: true,
            status: 503,
            statusText: "Custom Status Text",
            message: "Handled error",
            data: { custom: "data" },
            custom: "body",
          },
        });
      });

      it(`unhandled errors (${errorAction})`, async () => {
        const stderrMock = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const consoleErrorMock = vi.spyOn(console, "error").mockImplementation(() => {});
        let res;
        try {
          res = await callHandler({
            url: `/errors/throw?unhandled&action=${errorAction}`,
            headers: { Accept: "application/json" },
          });
        } finally {
          stderrMock.mockRestore();
          consoleErrorMock.mockRestore();
        }
        // TODO
        // expect(consoleErrorMock).toHaveBeenCalledExactlyOnceWith(
        //   expect.stringContaining("Unhandled error")
        // );
        if (!ctx.isDev) {
          // Prod
          expect(res).toMatchObject({
            status: 500,
            headers: {
              "content-type": "application/json; charset=utf-8",
            },
            data: {
              error: true,
              unhandled: true,
              status: 500,
            },
          });
        } else {
          // Dev
          expect(res).toMatchObject({
            status: 500,
            headers: {
              "content-type": "application/json; charset=utf-8",
            },
            data: {
              error: true,
              unhandled: true,
              status: 500,
              message: "HTTPError",
              stack: expect.arrayContaining(["Unhandled error"]),
            },
          });
        }
      });
    }
  });

  describe("async context", () => {
    it.skipIf(!ctx.nitro!.options.node)("works", async () => {
      const { data } = await callHandler({ url: "/context?foo" });
      expect(data).toMatchObject({
        context: {
          path: "/context?foo",
        },
      });
    });
  });

  describe("environment variables", () => {
    it("can load environment variables from runtimeConfig", async () => {
      const { data } = await callHandler({ url: "/config" });
      expect(data.runtimeConfig.hello).toBe("world");
      expect(data.runtimeConfig.helloThere).toBe("general");
      expect(data.runtimeConfig.secret).toBeUndefined();
    });
  });

  describe("cache", () => {
    it.skipIf(isWindows && ctx.preset === "nitro-dev")(
      "should setItem before returning response the first time",
      async () => {
        const {
          data: { timestamp },
        } = await callHandler({ url: "/api/cached" });

        // TODO
        // expect(eventContextCache?.options.swr).toBe(true);

        const calls = await Promise.all([
          callHandler({ url: "/api/cached" }),
          callHandler({ url: "/api/cached" }),
          callHandler({ url: "/api/cached" }),
        ]);

        for (const call of calls) {
          expect(call.data.timestamp).toBe(timestamp);
          // TODO
          // expect(call.data.eventContextCache.options.swr).toBe(true);
        }
      }
    );
  });

  describe("scanned files", () => {
    it("Allow having extra method in file name", async () => {
      expect((await callHandler({ url: "/api/methods/get" })).data).toBe("get");
      expect((await callHandler({ url: "/api/methods/foo.get" })).data).toBe("foo.get");
    });

    it("Matches the QUERY method suffix", async () => {
      expect((await callHandler({ url: "/api/methods/search", method: "QUERY" })).data).toBe(
        "query"
      );
      expect((await callHandler({ url: "/api/methods/search" })).data).toBe("get");
    });

    it("Falls back to the GET route for HEAD requests", async () => {
      const fallback = await callHandler({ url: "/api/methods/search", method: "HEAD" });
      expect(fallback.status).toBe(200);
      expect(fallback.data || "").toBe("");
      const get = await callHandler({ url: "/api/methods/head" });
      expect(get.headers["x-handler"]).toBe("get");
      const head = await callHandler({ url: "/api/methods/head", method: "HEAD" });
      expect(head.headers["x-handler"]).toBe("head");
    });

    it("Does not answer HEAD requests with `head: false` GET routes (config)", async () => {
      const get = await callHandler({ url: "/api/methods/no-head" });
      expect(get.status).toBe(200);
      expect(get.headers["x-handler"]).toBe("get");
      const head = await callHandler({ url: "/api/methods/no-head", method: "HEAD" });
      expect(head.status).not.toBe(200);
      expect(head.headers["x-handler"]).toBeUndefined();
    });

    it("Runs GET-scoped middleware for HEAD requests", async () => {
      for (const method of ["GET", "HEAD"]) {
        const denied = await callHandler({ url: "/api/methods/guarded", method });
        expect(denied.status, method).toBe(401);
        expect(denied.headers["x-handler"], method).toBeUndefined();
        const allowed = await callHandler({
          url: "/api/methods/guarded",
          method,
          headers: { authorization: "token" },
        });
        expect(allowed.status, method).toBe(200);
        expect(allowed.headers["x-handler"], method).toBe("get");
      }
    });
  });

  describe.skipIf(ctx.preset === "cloudflare-worker")("wasm", () => {
    it("dynamic import wasm", async () => {
      expect((await callHandler({ url: "/wasm/dynamic-import" })).data).toBe("2+3=5");
    });

    it("static import wasm", async () => {
      expect((await callHandler({ url: "/wasm/static-import" })).data).toBe("2+3=5");
    });
  });

  describe.skipIf(
    isWindows ||
      !ctx.nitro!.options.node ||
      ctx.isLambda ||
      ctx.isWorker ||
      ["bun", "deno-server", "netlify", "netlify-legacy"].includes(ctx.preset)
  )("Database", () => {
    it("works", async () => {
      const { data, headers } = await callHandler({ url: "/api/db" });
      expect(headers["server-timing"]).toMatch(
        /^db;desc="4 queries";dur=[\d.]+, total;dur=[\d.]+$/
      );
      expect(data).toMatchObject({
        rows: [
          {
            id: "1001",
            firstName: "John",
            lastName: "Doe",
            email: "",
          },
        ],
      });
    });
  });

  describe("server timing", () => {
    // `kv` and `db` need `node:async_hooks` and `node:diagnostics_channel`
    const hasAsyncContext = !ctx.isWorker;

    it("adds total to route responses", async () => {
      const { headers } = await callHandler({ url: "/server-timing/total" });
      expect(headers["server-timing"]).toMatch(/^total;dur=[\d.]+$/);
    });

    it("adds total to thrown errors and 404s", async () => {
      const thrown = await callHandler({ url: "/server-timing/throw" });
      expect(thrown.status).toBe(503);
      expect(thrown.headers["server-timing"]).toMatch(/^total;dur=[\d.]+$/);

      const notFound = await callHandler({ url: "/api/server-timing-not-found" });
      expect(notFound.status).toBe(404);
      expect(notFound.headers["server-timing"]).toMatch(/^total;dur=[\d.]+$/);
    });

    it("merges h3 setServerTiming entries", async () => {
      const { headers } = await callHandler({ url: "/server-timing/custom" });
      expect(headers["server-timing"]).toMatch(/^custom;desc="Custom";dur=1, total;dur=[\d.]+$/);
    });

    it("keeps h3 setServerTiming entries on error responses", async () => {
      const { status, headers } = await callHandler({ url: "/server-timing/custom-throw" });
      expect(status).toBe(503);
      expect(headers["server-timing"]).toMatch(/^custom;desc="Custom";dur=1, total;dur=[\d.]+$/);
    });

    it("keeps entries set by the server entry", async () => {
      const { headers } = await callHandler({ url: "/server-entry-timing" });
      expect(headers["server-timing"]).toMatch(/^app;desc="App";dur=5, total;dur=[\d.]+$/);
    });

    // The handler's entry describes the request that ran it, so a hit doesn't repeat it
    it("reports cached handler status", async () => {
      const url = `/server-timing/cached/${++serverTimingCacheKey}`;
      const first = await callHandler({ url });
      expect(first.headers["server-timing"]).toMatch(
        /^mw;dur=1, handler;dur=2, cache;desc="miss";dur=[\d.]+, total;dur=[\d.]+$/
      );
      const second = await callHandler({ url });
      expect(second.headers["server-timing"]).toMatch(
        /^mw;dur=1, cache;desc="hit";dur=[\d.]+, total;dur=[\d.]+$/
      );
    });

    it("reports cache route rule status", async () => {
      const url = `/rules/swr/server-timing/cached/${++serverTimingCacheKey}`;
      const first = await callHandler({ url });
      expect(first.headers["server-timing"]).toMatch(
        /^mw;dur=1, handler;dur=2, cache;desc="miss";dur=[\d.]+, total;dur=[\d.]+$/
      );
      const second = await callHandler({ url });
      expect(second.headers["server-timing"]).toMatch(
        /^mw;dur=1, cache;desc="hit";dur=[\d.]+, total;dur=[\d.]+$/
      );
    });

    it("reports bypassed cached handlers", async () => {
      const { headers } = await callHandler({
        url: `/server-timing/cached/${++serverTimingCacheKey}?bypass`,
      });
      expect(headers["server-timing"]).toMatch(
        /^mw;dur=1, handler;dur=2, cache;desc="bypass";dur=[\d.]+, total;dur=[\d.]+$/
      );
    });

    it.runIf(hasAsyncContext)("reports kv operations", async () => {
      const { headers } = await callHandler({ url: "/server-timing/kv" });
      expect(headers["server-timing"]).toMatch(/^kv;desc="2 ops";dur=[\d.]+, total;dur=[\d.]+$/);
    });
  });

  describe("Environment specific routes", () => {
    it("filters based on dev|prod", async () => {
      const { data } = await callHandler({ url: "/env" });
      expect(data).toBe(ctx.isDev ? "dev env" : "prod env");
    });
  });

  it("raw imports", async () => {
    const { data } = await callHandler({ url: "/raw" });
    expect(data).toMatchObject({
      sql: "--",
      sqlts: "--",
      json: { isString: true, text: '{\n  "foo": "bar"\n}' },
      // Virtual modules are inlined from their rendered source, not read from disk
      virtual: { isString: true, hasFlag: true, isUint8Array: true, bytesHaveFlag: true },
    });
  });

  it("json imports keep their contents", async () => {
    const { data } = await callHandler({ url: "/json-import" });
    expect(data).toEqual({
      text: 'This file must keep import.meta.dev, import.meta.preset and "import.meta.baseURL" verbatim.',
    });
  });

  it("import attributes (bytes and text)", async () => {
    const textAsset = "this is an asset from a text file from nitro";
    const { data } = await callHandler({ url: "/import-attributes" });
    expect(data).toMatchObject({
      bin: {
        isUint8Array: true,
        bytes: Array.from({ length: 256 }, (_, i) => i).join(","),
      },
      sql: { isUint8Array: true, text: "--" },
      json: { isString: true, text: '{\n  "foo": "bar"\n}' },
      txtBytes: { isUint8Array: true, text: textAsset },
      txt: { isString: true, text: textAsset },
      replacements: {
        isString: true,
        text: "This file must keep import.meta.dev, import.meta.preset and import.meta.baseURL verbatim.",
      },
      reexported: {
        isString: true,
        text: textAsset,
        isUint8Array: true,
        bytesText: textAsset,
      },
      // Source files imported as text keep their contents (attribute syntax is not rewritten)
      source: { verbatim: true, rewritten: false },
      commented: { isString: true, text: textAsset },
      commentedScript: { isSource: true, evaluated: false },
    });
  });

  it.skipIf(
    process.env.OFFLINE /* connect */ ||
      ["cloudflare-worker", "cloudflare-module-legacy"].includes(ctx.preset)
  )("nodejs compatibility", async () => {
    const { data, status } = await callHandler({ url: "/node-compat" });
    expect(status).toBe(200);
    for (const key in data) {
      if (ctx.preset === "deno-server" && key === "globals:BroadcastChannel") {
        continue; // unstable API
      }
      if (
        ctx.preset === "zephyr" &&
        key.startsWith("globals:") &&
        ctx.nitro!.options.builder === "rspack"
      ) {
        continue;
      }
      if (
        ctx.preset.includes("cloudflare") &&
        key.startsWith("globals:") &&
        ["rolldown", "rspack", "bun"].includes(ctx.nitro!.options.builder as string)
      ) {
        continue;
      }
      expect(data[key], key).toBe(true);
    }
  });
}
