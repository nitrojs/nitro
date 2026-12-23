import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Nitro, NitroOptions } from "nitro/types";

import { writeHeaders, writeRedirects } from "../../src/presets/netlify/utils.ts";
import {
  moveCFRedirects,
  writeCFHeaders,
  writeCFPagesRedirects,
} from "../../src/presets/cloudflare/utils.ts";
import { writeEdgeOneConfig } from "../../src/presets/edgeone/utils.ts";
import { isSplatExpressible, sortRoutes } from "../../src/presets/_utils/routes.ts";

const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function createNitro(options: Partial<NitroOptions>) {
  const dir = await mkdtemp(join(tmpdir(), "nitro-preset-route-config-"));
  dirs.push(dir);
  await mkdir(join(dir, "public"));
  const nitro = {
    _prerenderedRoutes: [],
    scannedHandlers: [],
    routing: { sync: () => {}, routes: { routes: [] } },
    logger: { info: vi.fn(), warn: vi.fn() },
    options: {
      baseURL: "/",
      static: false,
      handlers: [],
      routeRules: {},
      publicAssets: [],
      // Resolved output dirs always end with a slash
      output: {
        dir: dir + "/",
        publicDir: join(dir, "public") + "/",
        serverDir: join(dir, "server") + "/",
      },
      ...options,
    },
  } as unknown as Nitro;
  return { dir, nitro };
}

// `_redirects` rules are matched in order, first match wins
const redirectSources = (contents: string) =>
  contents
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(/\s+/)[0]);

describe("netlify _redirects and _headers", () => {
  it("lists more specific redirects first", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/a/b": { redirect: { to: "/b", status: 302 } },
        "/a/:id": { redirect: { to: "/id", status: 302 } },
        "/a/**": { redirect: { to: "/all", status: 302 } },
      },
    });
    await writeRedirects(nitro);
    const redirects = await readFile(join(dir, "public/_redirects"), "utf8");
    expect(redirectSources(redirects)).toEqual(["/a/b", "/a/:id", "/a/*"]);
  });

  it("converts named catch-all params to a splat", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/old/**:path": { redirect: { to: "/new/**", status: 302 } },
        "/hdr/**:path": { headers: { "x-hdr": "1" } },
      },
    });
    await writeRedirects(nitro);
    await writeHeaders(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/old/*\t/new/:splat\t302!\n"
    );
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe("/hdr/*\n  x-hdr: 1\n");
  });

  it("prefixes sources with the baseURL and writes to the publish root", async () => {
    const { dir, nitro } = await createNitro({
      baseURL: "/base/",
      static: true,
      routeRules: {
        "/old/**": { redirect: { to: "/new/**", status: 301 } },
        "/hdr/**": { headers: { "x-hdr": "1" } },
      },
    });
    // Netlify presets output public assets to `dist/{{ baseURL }}`
    nitro.options.output.publicDir = join(dir, "public/base") + "/";
    await mkdir(nitro.options.output.publicDir);
    await writeFile(join(nitro.options.output.publicDir, "404.html"), "");
    await writeRedirects(nitro);
    await writeHeaders(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/base/old/*\t/new/:splat\t301!\n/base/* /base/404.html 404"
    );
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe("/base/hdr/*\n  x-hdr: 1\n");

    // Rebuilding does not merge the previous output again
    await writeRedirects(nitro);
    await writeHeaders(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/base/old/*\t/new/:splat\t301!\n/base/* /base/404.html 404"
    );
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe("/base/hdr/*\n  x-hdr: 1\n");
  });

  it("moves user files from the baseURL dir to the publish root", async () => {
    const { dir, nitro } = await createNitro({
      baseURL: "/base/",
      routeRules: {
        "/old/**": { redirect: { to: "/new/**", status: 301 } },
        "/hdr/**": { headers: { "x-hdr": "1" } },
      },
    });
    nitro.options.output.publicDir = join(dir, "public/base") + "/";
    await mkdir(nitro.options.output.publicDir);
    await writeFile(join(nitro.options.output.publicDir, "_redirects"), "/user /other 302");
    await writeFile(join(nitro.options.output.publicDir, "_headers"), "/user\n  x-user: 1");
    await writeRedirects(nitro);
    await writeHeaders(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/user /other 302\n/base/old/*\t/new/:splat\t301!\n"
    );
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe(
      "/user\n  x-user: 1\n/base/hdr/*\n  x-hdr: 1\n"
    );
    expect(existsSync(join(dir, "public/base/_redirects"))).toBe(false);
    expect(existsSync(join(dir, "public/base/_headers"))).toBe(false);
  });

  it("keeps a user fallback under the baseURL", async () => {
    const { dir, nitro } = await createNitro({
      baseURL: "/base/",
      routeRules: { "/old/**": { redirect: { to: "/new/**", status: 301 } } },
    });
    nitro.options.output.publicDir = join(dir, "public/base") + "/";
    await mkdir(nitro.options.output.publicDir);
    await writeFile(
      join(nitro.options.output.publicDir, "_redirects"),
      "/base/* /base/index.html 200"
    );
    await writeRedirects(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/base/* /base/index.html 200"
    );
  });

  it("writes to a custom publicDir that does not end with the baseURL", async () => {
    const { dir, nitro } = await createNitro({
      baseURL: "/app/",
      routeRules: { "/old/**": { redirect: { to: "/new/**", status: 301 } } },
    });
    await writeRedirects(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/app/old/*\t/new/:splat\t301!\n"
    );
    expect(existsSync(join(dir, "_redirects"))).toBe(false);
  });

  it("skips rules without headers", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/**": { cors: {}, headers: {} },
        "/hdr/**": { headers: { "x-hdr": "1" } },
      },
    });
    await writeHeaders(nitro);
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe("/hdr/*\n  x-hdr: 1\n");
  });

  it("adds the CORS headers of public asset dirs", async () => {
    const { dir, nitro } = await createNitro({
      baseURL: "/app/",
      routeRules: { "/**": { cors: {} } },
      publicAssets: [{ dir: "public", baseURL: "/build" }],
    });
    await writeHeaders(nitro);
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe(
      "/app/build/*\n  access-control-allow-origin: *\n  access-control-expose-headers: *\n"
    );
  });

  it("keeps CORS headers of the user `_headers` for public asset dirs", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: { "/**": { cors: {} } },
      publicAssets: [{ dir: "public", baseURL: "/build" }],
    });
    const userHeaders = "/build/*\n  access-control-allow-origin: https://nitro.build\n";
    await writeFile(join(dir, "public/_headers"), userHeaders);
    await writeHeaders(nitro);
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe(
      userHeaders + "\n/build/*\n  access-control-expose-headers: *\n"
    );
  });

  it("skips method-scoped rules with a warning", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "GET /old/**": { redirect: { to: "/new/**", status: 302 } },
        "/plain/**": { redirect: { to: "/other/**", status: 302 } },
        "GET /hdr/**": { headers: { "x-get": "1" } },
        "/hdr/**": { headers: { "x-hdr": "1" } },
      },
    });
    await writeRedirects(nitro);
    await writeHeaders(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/plain/*\t/other/:splat\t302!\n"
    );
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe("/hdr/*\n  x-hdr: 1\n");
    expect(nitro.logger.warn).toHaveBeenCalledTimes(2);
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`GET \/old\/\*\*`.*`_redirects`/)
    );
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`GET \/hdr\/\*\*`.*`_headers`/)
    );
  });

  it("skips redirects that would shadow a skipped method-scoped redirect", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/old/**": { redirect: { to: "/a/**", status: 302 } },
        "GET /old/**": { redirect: { to: "/b/**", status: 302 } },
        "/old/specific": { redirect: { to: "/sp", status: 302 } },
        "/s/**": { redirect: { to: "/t/**", status: 302 } },
        "GET /s/a": { redirect: { to: "/u", status: 302 } },
        "/keep/**": { redirect: { to: "/k/**", status: 302 } },
      },
    });
    await writeRedirects(nitro);
    const redirects = await readFile(join(dir, "public/_redirects"), "utf8");
    expect(redirectSources(redirects).sort()).toEqual(["/keep/*", "/old/specific"]);
    expect(nitro.logger.warn).toHaveBeenCalledTimes(4);
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`\/old\/\*\*`.*`GET \/old\/\*\*`/)
    );
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`\/s\/\*\*`.*`GET \/s\/a`/)
    );
  });
  it("skips route rules the splat syntax cannot express", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/ok/:id": { redirect: { to: "/id", status: 302 } },
        "/num/:id(\\d+)": { redirect: { to: "/num", status: 302 } },
        "/opt/:id?": { redirect: { to: "/opt", status: 302 } },
        "/ok/**": { headers: { "x-ok": "1" } },
        "/files/*.png": { headers: { "x-png": "1" } },
        "/a/**/b": { headers: { "x-ab": "1" } },
      },
    });
    await writeRedirects(nitro);
    await writeHeaders(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe("/ok/:id\t/id\t302!\n");
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe(
      "/files/*.png\n  x-png: 1\n/ok/*\n  x-ok: 1\n"
    );
    expect(nitro.logger.warn).toHaveBeenCalledTimes(3);
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`\/a\/\*\*\/b`.*`_headers`/)
    );
  });

  it("skips redirects that would shadow an unexpressible redirect", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/num/:id(\\d+)": { redirect: { to: "/n", status: 302 } },
        "/num/**": { redirect: { to: "/all", status: 302 } },
        "/keep/**": { redirect: { to: "/k", status: 302 } },
      },
    });
    await writeRedirects(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe("/keep/*\t/k\t302!\n");
    expect(nitro.logger.warn).toHaveBeenCalledTimes(2);
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`\/num\/\*\*`.*`\/num\/:id\(\\d\+\)`/)
    );
  });

  // https://github.com/nitrojs/nitro/issues/1415
  it("forces redirects so that they apply where a file exists", async () => {
    const { dir, nitro } = await createNitro({
      static: true,
      routeRules: {
        "/old/**": { redirect: { to: "/new/**", status: 307 } },
        "/moved": { redirect: { to: "https://nitro.build", status: 301 } },
      },
    });
    await writeFile(join(dir, "public/404.html"), "");
    await writeRedirects(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/moved\thttps://nitro.build\t301!\n/old/*\t/new/:splat\t302!\n/* /404.html 404"
    );
  });

  it("keeps paths that a more specific rule opts out of a redirect", async () => {
    const { dir, nitro } = await createNitro({
      baseURL: "/base/",
      routeRules: {
        "/old/**": { redirect: { to: "/new/**", status: 302 } },
        "/old/keep/**": { redirect: false },
        "/old/keep/sub": { redirect: { to: "/sub", status: 302 } },
        "/old/user/:id": { redirect: false },
        "/unrelated": { redirect: false },
      },
    });
    await writeRedirects(nitro);
    const lines = (await readFile(join(dir, "public/_redirects"), "utf8")).trim().split("\n");
    expect(lines.at(-1)).toBe("/base/old/*\t/new/:splat\t302!");
    expect(lines.indexOf("/base/old/keep/sub\t/sub\t302!")).toBeLessThan(
      lines.indexOf("/base/old/keep/*\t/base/old/keep/:splat\t200")
    );
    expect(lines).toContain("/base/old/keep/*\t/base/old/keep/:splat\t200");
    expect(lines).toContain("/base/old/user/:id\t/base/old/user/:id\t200");
    expect(lines).toHaveLength(4);
    expect(nitro.logger.warn).not.toHaveBeenCalled();
  });

  it("does not force redirects with an opt-out that `_redirects` cannot express", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/old/**": { redirect: { to: "/new/**", status: 302 } },
        "GET /old/keep": { redirect: false },
        "/other/**": { redirect: { to: "/o/**", status: 302 } },
      },
    });
    await writeRedirects(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/other/*\t/o/:splat\t302!\n/old/*\t/new/:splat\t302\n"
    );
    expect(nitro.logger.warn).toHaveBeenCalledTimes(1);
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`\/old\/\*\*`.*`GET \/old\/keep`/)
    );
  });

  // Netlify ignores a splat rule at its own target, unless the target has a query
  it("does not redirect requests that are already at the target in a loop", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/docs/**": { redirect: { to: "/docs/v2/**", status: 302 } },
        "/query/**": { redirect: { to: "/query/x?y=1", status: 302 } },
        "/user/:id": { redirect: { to: "/user/me", status: 302 } },
      },
    });
    await writeRedirects(nitro);
    const redirects = await readFile(join(dir, "public/_redirects"), "utf8");
    expect(redirects).toContain("/user/me\t/user/me\t200\n/user/:id\t/user/me\t302!\n");
    expect(redirects).toContain("/query/x\t/query/x\t200\n/query/*\t/query/x?y=1\t302!\n");
    expect(redirects).toContain("/docs/*\t/docs/v2/:splat\t302!\n");
    expect(redirects).not.toContain("/docs/v2/*");
  });

  it("answers paths kept out of a redirect with the 404 page in static builds", async () => {
    const { dir, nitro } = await createNitro({
      static: true,
      baseURL: "/base/",
      routeRules: {
        "/old/**": { redirect: { to: "/new/**", status: 302 } },
        "/old/keep/**": { redirect: false },
      },
    });
    await writeFile(join(dir, "public/404.html"), "");
    await writeRedirects(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/base/old/keep/*\t/base/404.html\t404\n/base/old/*\t/new/:splat\t302!\n/base/* /base/404.html 404"
    );
  });

  it("does not force redirects to the same path with or without a trailing slash", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/docs": { redirect: { to: "/docs/", status: 301 } },
        "/guide/": { redirect: { to: "/guide", status: 301 } },
      },
    });
    await writeRedirects(nitro);
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe(
      "/guide/\t/guide\t301\n/docs\t/docs/\t301\n"
    );
  });
});

describe("cloudflare pages _redirects and _headers", () => {
  it("lists more specific redirects first", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/a/b": { redirect: { to: "/b", status: 302 } },
        "/a/:id": { redirect: { to: "/id", status: 302 } },
        "/a/**": { redirect: { to: "/all", status: 302 } },
      },
    });
    await writeCFPagesRedirects(nitro);
    const redirects = await readFile(join(dir, "_redirects"), "utf8");
    expect(redirectSources(redirects)).toEqual(["/a/b", "/a/:id", "/a/*"]);
  });

  it("interpolates the splat into redirect targets", async () => {
    const { dir, nitro } = await createNitro({
      baseURL: "/base/",
      routeRules: {
        "/old/**:path": { redirect: { to: "/new/**", status: 301 } },
        "/ext/**": { redirect: { to: "https://nitro.build/**", status: 302 } },
        "/cdn/**": { redirect: { to: "//cdn.nitro.build/**", status: 302 } },
        "/hdr/**:path": { headers: { "x-hdr": "1" } },
      },
    });
    await writeCFPagesRedirects(nitro);
    await writeCFHeaders(nitro, "output");
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe(
      "/base/cdn/*\t//cdn.nitro.build/:splat\t302\n/base/ext/*\thttps://nitro.build/:splat\t302\n/base/old/*\t/new/:splat\t301\n"
    );
    expect(await readFile(join(dir, "_headers"), "utf8")).toBe("/base/hdr/*\n  x-hdr: 1");
  });

  it("skips rules without headers", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/**": { cors: {}, headers: {} },
        "/hdr/**": { headers: { "x-hdr": "1" } },
      },
    });
    await writeCFHeaders(nitro, "output");
    expect(await readFile(join(dir, "_headers"), "utf8")).toBe("/hdr/*\n  x-hdr: 1");
  });

  it("adds the CORS headers of public asset dirs", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: { "/**": { cors: {} }, "/hdr/**": { headers: { "x-hdr": "1" } } },
      publicAssets: [{ dir: "public", baseURL: "/build" }],
    });
    await writeCFHeaders(nitro, "output");
    expect(await readFile(join(dir, "_headers"), "utf8")).toBe(
      "/hdr/*\n  x-hdr: 1\n/build/*\n  access-control-allow-origin: *\n  access-control-expose-headers: *"
    );
  });

  it("keeps CORS headers of the user `_headers` for public asset dirs", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: { "/**": { cors: {} } },
      publicAssets: [{ dir: "public", baseURL: "/build" }],
    });
    const userHeaders = "/build/*\n  access-control-allow-origin: https://nitro.build";
    await writeFile(join(dir, "_headers"), userHeaders);
    await writeCFHeaders(nitro, "output");
    expect(await readFile(join(dir, "_headers"), "utf8")).toBe(
      "/build/*\n  access-control-expose-headers: *\n" + userHeaders
    );
  });

  it("skips method-scoped rules with a warning", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "GET /old/**": { redirect: { to: "/new/**", status: 302 } },
        "/plain/**": { redirect: { to: "/other/**", status: 302 } },
        "GET /hdr/**": { headers: { "x-get": "1" } },
        "/hdr/**": { headers: { "x-hdr": "1" } },
      },
    });
    await writeCFPagesRedirects(nitro);
    await writeCFHeaders(nitro, "output");
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe("/plain/*\t/other/:splat\t302\n");
    expect(await readFile(join(dir, "_headers"), "utf8")).toBe("/hdr/*\n  x-hdr: 1");
    expect(nitro.logger.warn).toHaveBeenCalledTimes(2);
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`GET \/old\/\*\*`.*`_redirects`/)
    );
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`GET \/hdr\/\*\*`.*`_headers`/)
    );
  });

  it("skips redirects that would shadow a skipped method-scoped redirect", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/old/**": { redirect: { to: "/a/**", status: 302 } },
        "GET /old/**": { redirect: { to: "/b/**", status: 302 } },
        "/old/specific": { redirect: { to: "/sp", status: 302 } },
        "/s/**": { redirect: { to: "/t/**", status: 302 } },
        "GET /s/a": { redirect: { to: "/u", status: 302 } },
        "/keep/**": { redirect: { to: "/k/**", status: 302 } },
      },
    });
    await writeCFPagesRedirects(nitro);
    const redirects = await readFile(join(dir, "_redirects"), "utf8");
    expect(redirectSources(redirects).sort()).toEqual(["/keep/*", "/old/specific"]);
    expect(nitro.logger.warn).toHaveBeenCalledTimes(4);
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`\/old\/\*\*`.*`GET \/old\/\*\*`/)
    );
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`\/s\/\*\*`.*`GET \/s\/a`/)
    );
  });
  it("skips route rules the splat syntax cannot express", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/ok/:id": { redirect: { to: "/id", status: 302 } },
        "/num/:id(\\d+)": { redirect: { to: "/num", status: 302 } },
        "/files/*.png": { redirect: { to: "/png", status: 302 } },
        "/ok/**": { headers: { "x-ok": "1" } },
        "/a/:id/*.png": { headers: { "x-png": "1" } },
        "/a/**/b": { headers: { "x-ab": "1" } },
      },
    });
    await writeCFPagesRedirects(nitro);
    await writeCFHeaders(nitro, "output");
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe("/ok/:id\t/id\t302\n");
    expect(await readFile(join(dir, "_headers"), "utf8")).toBe(
      "/ok/*\n  x-ok: 1\n/a/:id/*.png\n  x-png: 1"
    );
    expect(nitro.logger.warn).toHaveBeenCalledTimes(3);
  });

  // `_redirects` also applies to static files, so the opted out ones are rewritten to themselves
  const optOutRules = {
    "/blog/**": { redirect: { to: "https://example.com/**", status: 302 } },
    "/blog/feed.xml": { redirect: false },
    "/blog/keep/**": { redirect: false },
    "/other": { redirect: false },
  } as Partial<NitroOptions>["routeRules"];

  it("keeps `redirect: false` paths out of broader redirects", async () => {
    const { dir, nitro } = await createNitro({ routeRules: optOutRules });
    await writeCFPagesRedirects(nitro);
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe(
      "/blog/keep\t/blog/keep\t200\n/blog/keep/*\t/blog/keep/:splat\t200\n/blog/feed.xml\t/blog/feed.xml\t200\n/blog/*\thttps://example.com/:splat\t302\n"
    );
  });

  it("writes the same opt-out rewrites, with the baseURL, in static builds", async () => {
    const { dir, nitro } = await createNitro({
      static: true,
      baseURL: "/base/",
      routeRules: optOutRules,
    });
    await writeCFPagesRedirects(nitro);
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe(
      "/base/blog/keep\t/base/blog/keep\t200\n/base/blog/keep/*\t/base/blog/keep/:splat\t200\n/base/blog/feed.xml\t/base/blog/feed.xml\t200\n/base/blog/*\thttps://example.com/:splat\t302\n"
    );
  });

  it("skips opt-outs that `_redirects` cannot rewrite or that no written redirect covers", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/blog/**": { redirect: { to: "/new/**", status: 302 } },
        // A single-segment `*` would match any depth as a splat
        "/blog/one/*": { redirect: false },
        "/blog/:id(\\d+)": { redirect: false },
        "GET /blog/get": { redirect: false },
        // Method-scoped redirects are not written to `_redirects`
        "GET /api/**": { redirect: { to: "/v2/**", status: 302 } },
        "/api/keep": { redirect: false },
      },
    });
    await writeCFPagesRedirects(nitro);
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe("/blog/*\t/new/:splat\t302\n");
    expect(nitro.logger.warn).toHaveBeenCalledTimes(1);
    expect(nitro.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/`GET \/api\/\*\*`/));
  });

  // The runtime does not redirect a request that is already at the target
  it("rewrites a redirect target that the redirect also matches to itself", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/docs/**": { redirect: { to: "/docs/v2/**", status: 302 } },
        "/guide/**": { redirect: { to: "/guide/v2/**?ref=old", status: 301 } },
        "/**": { redirect: { to: "/maintenance", status: 307 } },
      },
    });
    await writeCFPagesRedirects(nitro);
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe(
      "/guide/v2\t/guide/v2\t200\n/guide/v2/*\t/guide/v2/:splat\t200\n/guide/*\t/guide/v2/:splat?ref=old\t301\n/docs/v2\t/docs/v2\t200\n/docs/v2/*\t/docs/v2/:splat\t200\n/docs/*\t/docs/v2/:splat\t302\n/maintenance\t/maintenance\t200\n/*\t/maintenance\t307\n"
    );
  });

  it("does not rewrite redirect targets that the redirect does not fully match", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/old/**": { redirect: { to: "/new/**", status: 302 } },
        // Nothing loops when the target is broader than the redirect
        "/docs/v2/old/**": { redirect: { to: "/docs/v2/**", status: 302 } },
        "/:lang/docs/**": { redirect: { to: "/en/**", status: 302 } },
        "/blog/**": { redirect: { to: "https://blog.example.com/**", status: 302 } },
        "/shop/**": { redirect: { to: "//shop.example.com/**", status: 302 } },
        "/u/**": { redirect: { to: "/u/:id/profile", status: 302 } },
        // The runtime redirects these again too
        "/**": { redirect: { to: "/**?utm=x", status: 302 } },
      },
    });
    await writeCFPagesRedirects(nitro);
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe(
      "/u/*\t/u/:id/profile\t302\n/shop/*\t//shop.example.com/:splat\t302\n/blog/*\thttps://blog.example.com/:splat\t302\n/docs/v2/old/*\t/docs/v2/:splat\t302\n/old/*\t/new/:splat\t302\n/:lang/docs/*\t/en/:splat\t302\n/*\t/:splat?utm=x\t302\n"
    );
  });

  it("rewrites redirect targets under the baseURL in static builds", async () => {
    const { dir, nitro } = await createNitro({
      static: true,
      baseURL: "/base/",
      routeRules: {
        "/docs/**": { redirect: { to: "/base/docs/v2/**", status: 302 } },
        // Targets are not prefixed with the baseURL: this one is outside of it
        "/api/**": { redirect: { to: "/api/v2/**", status: 302 } },
      },
    });
    await writeCFPagesRedirects(nitro);
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe(
      "/base/api/*\t/api/v2/:splat\t302\n/base/docs/v2\t/base/docs/v2\t200\n/base/docs/v2/*\t/base/docs/v2/:splat\t200\n/base/docs/*\t/base/docs/v2/:splat\t302\n"
    );
  });

  it("writes each rewrite once", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/docs/**": { redirect: { to: "/docs/v2/**", status: 302 } },
        "/docs/v2/**": { redirect: false },
        "/**": { redirect: { to: "/docs/v2", status: 307 } },
      },
    });
    await writeCFPagesRedirects(nitro);
    expect(await readFile(join(dir, "_redirects"), "utf8")).toBe(
      "/docs/v2\t/docs/v2\t200\n/docs/v2/*\t/docs/v2/:splat\t200\n/docs/*\t/docs/v2/:splat\t302\n/*\t/docs/v2\t307\n"
    );
  });
});

describe("cloudflare workers _headers and _redirects", () => {
  it("writes `_headers` to the assets root and moves user files from the baseURL dir", async () => {
    const { dir, nitro } = await createNitro({
      baseURL: "/base/",
      routeRules: { "/hdr/**": { headers: { "x-hdr": "1" } } },
    });
    // Resolved output paths end with a slash
    nitro.options.output.publicDir = join(dir, "public/base") + "/";
    await mkdir(nitro.options.output.publicDir);
    await writeFile(join(nitro.options.output.publicDir, "_headers"), "/user\n  x-user: 1");
    await writeFile(join(nitro.options.output.publicDir, "_redirects"), "/user /other 302");
    await writeCFHeaders(nitro, "assets");
    await moveCFRedirects(nitro);
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe(
      "/base/hdr/*\n  x-hdr: 1\n/user\n  x-user: 1"
    );
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe("/user /other 302");
    expect(existsSync(join(dir, "public/base/_headers"))).toBe(false);
    expect(existsSync(join(dir, "public/base/_redirects"))).toBe(false);
  });

  it("keeps a user `_headers` with a fallback as is", async () => {
    const { dir, nitro } = await createNitro({
      baseURL: "/base/",
      routeRules: { "/hdr/**": { headers: { "x-hdr": "1" } } },
    });
    nitro.options.output.publicDir = join(dir, "public/base") + "/";
    await mkdir(nitro.options.output.publicDir);
    await writeFile(join(nitro.options.output.publicDir, "_headers"), "/* \n  x-all: 1");
    await writeCFHeaders(nitro, "assets");
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe("/* \n  x-all: 1");
    expect(existsSync(join(dir, "public/base/_headers"))).toBe(false);
  });

  it("writes to the public dir without a baseURL", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: { "/hdr/**": { headers: { "x-hdr": "1" } } },
    });
    await writeFile(join(dir, "public/_redirects"), "/user /other 302");
    await writeCFHeaders(nitro, "assets");
    await moveCFRedirects(nitro);
    expect(await readFile(join(dir, "public/_headers"), "utf8")).toBe("/hdr/*\n  x-hdr: 1");
    expect(await readFile(join(dir, "public/_redirects"), "utf8")).toBe("/user /other 302");
  });

  it.each([
    [
      "a param rule",
      { "/**": "none", "/p/:id": "all", "/p/0": "none" },
      { "/p/0": ["none, all", "none"], "/p/1": ["none, all", "none, all"] },
    ],
    ["a root splat", { "/**": "all", "/": "none" }, { "/": ["none, all", "none"] }],
    [
      "several rules",
      { "/**": "a", "/p/:id": "b", "/p/:id/**": "c", "/p/0/x": "d" },
      { "/p/0/x": ["d, c", "d"], "/p/z": ["b", "b"], "/p/z/y": ["a, c", "a, c"] },
    ],
  ])("does not detach the header of a more specific rule (%s)", async (_name, values, expected) => {
    const { dir, nitro } = await createNitro({ routeRules: headerRules(values) });
    await writeCFHeaders(nitro, "assets");
    const file = await readFile(join(dir, "public/_headers"), "utf8");
    for (const [path, [deployed, local]] of Object.entries(expected)) {
      expect(resolveHeader(file, path, { byteOrder: true }), `${path} deployed`).toBe(deployed);
      expect(resolveHeader(file, path), `${path} local`).toBe(local);
    }
  });

  it("does not detach a header of the user `_headers`", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: headerRules({ "/**": "a", "/admin/**": "b", "/other/**": "c" }),
    });
    await writeFile(join(dir, "public/_headers"), "/admin/x\n  X-Test: user");
    await writeCFHeaders(nitro, "assets");
    const file = await readFile(join(dir, "public/_headers"), "utf8");
    expect(resolveHeader(file, "/admin/x")).toContain("user");
    expect(resolveHeader(file, "/admin/x", { byteOrder: true })).toContain("user");
    expect(resolveHeader(file, "/other/x", { byteOrder: true })).toBe("c");
  });

  // Browsers ignore a joined `Cross-Origin-Resource-Policy`
  it.each(["assets", "output"] as const)(
    "joins user `_headers` values only for the files they match (%s)",
    async (outdir) => {
      const { dir, nitro } = await createNitro({
        routeRules: headerRules({ "/**": "cross-origin", "/private/**": "same-origin" }),
      });
      const headersPath = join(dir, outdir === "assets" ? "public/_headers" : "_headers");
      await writeFile(
        headersPath,
        "/private\n  X-Test: base\n/private/public.png\n  X-Test: cross-origin"
      );
      await writeCFHeaders(nitro, outdir);
      const file = await readFile(headersPath, "utf8");
      for (const byteOrder of outdir === "assets" ? [true, false] : [false]) {
        expect(resolveHeader(file, "/private/other.png", { byteOrder })).toBe("same-origin");
        expect(resolveHeader(file, "/private/public.png", { byteOrder })).toBe(
          "same-origin, cross-origin"
        );
      }
      expect(nitro.logger.warn).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["user `_headers`", {}, "/p/0\n  Cross-Origin-Resource-Policy: cross-origin"],
    ["route rule", { "/p/0": "cross-origin" }, undefined],
  ])("never joins single value headers (%s)", async (_name, rules, headersFile) => {
    const header = "Cross-Origin-Resource-Policy";
    const { dir, nitro } = await createNitro({
      routeRules: headerRules({ "/**": "cross-origin", "/p/:id": "same-origin", ...rules }, header),
    });
    if (headersFile) {
      await writeFile(join(dir, "public/_headers"), headersFile);
    }
    await writeCFHeaders(nitro, "assets");
    const file = await readFile(join(dir, "public/_headers"), "utf8");
    const opts = { byteOrder: true, header };
    expect(resolveHeader(file, "/p/1", opts)).toBe("same-origin");
    expect(resolveHeader(file, "/p/0", opts)).toBe("same-origin");
    expect(resolveHeader(file, "/other", opts)).toBe("cross-origin");
    expect(nitro.logger.warn).toHaveBeenCalledTimes(1);
    expect(nitro.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/runs last is used/));
  });

  it("does not join a single value header of `/` with `/**`", async () => {
    const header = "Cross-Origin-Resource-Policy";
    const { dir, nitro } = await createNitro({
      routeRules: headerRules({ "/**": "cross-origin", "/": "same-origin" }, header),
    });
    await writeCFHeaders(nitro, "assets");
    const file = await readFile(join(dir, "public/_headers"), "utf8");
    expect(resolveHeader(file, "/", { byteOrder: true, header })).toBe("cross-origin");
    expect(resolveHeader(file, "/", { header })).toBe("same-origin");
    expect(nitro.logger.warn).toHaveBeenCalledTimes(1);
  });

  it("does not join a single value header with an earlier user rule alone", async () => {
    const header = "Cross-Origin-Resource-Policy";
    const { dir, nitro } = await createNitro({
      routeRules: headerRules({ "/p/:id": "same-origin" }, header),
    });
    await writeFile(join(dir, "public/_headers"), `/p/0\n  ${header}: cross-origin`);
    await writeCFHeaders(nitro, "assets");
    const file = await readFile(join(dir, "public/_headers"), "utf8");
    expect(resolveHeader(file, "/p/0", { byteOrder: true, header })).toBe("same-origin");
    expect(nitro.logger.warn).toHaveBeenCalledTimes(1);
  });

  it("warns when a user `_headers` rule that Workers runs first sets the same header", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: headerRules({ "/**": "a", "/p/:id": "b" }),
    });
    await writeFile(join(dir, "public/_headers"), "/p/0\n  X-Test: user");
    await writeCFHeaders(nitro, "assets");
    const file = await readFile(join(dir, "public/_headers"), "utf8");
    expect(resolveHeader(file, "/p/0", { byteOrder: true })).toBe("a, user, b");
    expect(nitro.logger.warn).toHaveBeenCalledTimes(1);
    expect(nitro.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/`\/p\/:id`.*joined/));
  });

  // Deployed Workers run the rules in byte order of their path, unlike Miniflare
  it("warns about header overrides that Workers runs before the rule they override", async () => {
    const { nitro } = await createNitro({
      routeRules: {
        "/**": { headers: { "x-root": "0", "x-same": "0" } },
        "/": { headers: { "x-root": "1", "x-same": "0" } },
        "/p/:id": { headers: { "x-p": "0" } },
        "/p/0.txt": { headers: { "x-p": "1" } },
      },
    });
    await writeCFHeaders(nitro, "assets");
    expect(nitro.logger.warn).toHaveBeenCalledTimes(2);
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`x-root`.*`\/`.*`\/\*\*`/)
    );
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/`x-p`.*`\/p\/0\.txt`.*`\/p\/:id`/)
    );
  });

  it.each([
    ["the override runs later", "assets", { "/a/**": "0", "/a/b": "1", "/a/b/**": "2" }],
    ["a splat does not match its base", "assets", { "/foo/**": "0", "/foo": "1" }],
    [
      "the overlapping header is not written",
      "assets",
      { "/**": "0", "/:z/**": "0", "/:a/b/**": "1" },
    ],
    ["on Pages", "output", { "/**": "0", "/": "1" }],
  ] as const)("does not warn about header overrides when %s", async (_name, outdir, values) => {
    const { nitro } = await createNitro({
      routeRules: Object.fromEntries(
        Object.entries(values).map(([route, value]) => [route, { headers: { "x-test": value } }])
      ),
    });
    await writeCFHeaders(nitro, outdir);
    expect(nitro.logger.warn).not.toHaveBeenCalled();
  });
});

describe("isSplatExpressible", () => {
  it.each([
    ["/a/b", true, true],
    ["/a/:id", true, true],
    ["/a/:id_2", true, true],
    ["/a/**", true, true],
    ["/a/**:path", true, true],
    ["/a/*", true, true],
    ["/files/*.png", false, true],
    ["/a/*/b", false, true],
    ["/a/:id/*.png", false, true],
    ["/a/:_id", false, false],
    ["/a/:2nd", false, false],
    ["/a/:id(\\d+)", false, false],
    ["/a/:id?", false, false],
    ["/a/:x+", false, false],
    ["/a/:x*", false, false],
    ["/a/{b}?", false, false],
    ["/a/**/b", false, false],
  ])("%s -> _redirects: %s, _headers: %s", (route, redirects, headers) => {
    expect(isSplatExpressible(route, { file: "_redirects" })).toBe(redirects);
    expect(isSplatExpressible(route, { file: "_headers" })).toBe(headers);
  });
});

describe("edgeone config.json", () => {
  type Route = {
    src?: string;
    status?: number;
    headers?: Record<string, string>;
    methods?: string[];
    continue?: boolean;
  };

  async function buildRoutes(options: Partial<NitroOptions>): Promise<Route[]> {
    const { dir, nitro } = await createNitro(options);
    await writeEdgeOneConfig(nitro);
    return JSON.parse(await readFile(join(dir, "server/config.json"), "utf8")).routes;
  }

  // EdgeOne stops at the first matching route that does not `continue`
  const firstMatch = (routes: Route[], path: string) =>
    routes.find((r) => r.src && !r.continue && new RegExp(r.src).test(path));
  const headersFor = (routes: Route[], path: string) =>
    routes
      .filter((r) => r.src && r.headers && new RegExp(r.src).test(path))
      .reduce((headers, r) => ({ ...headers, ...r.headers }), {});

  it("matches route rules like the runtime does", async () => {
    const routes = await buildRoutes({
      baseURL: "/base/",
      routeRules: {
        "/file.json": { headers: { "x-file": "1" } },
        "/docs/**": { headers: { "x-docs": "1" } },
        "/single/*": { headers: { "x-single": "1" } },
      },
    });
    expect(headersFor(routes, "/base/file.json")).toEqual({ "x-file": "1" });
    expect(headersFor(routes, "/base/fileXjson")).toEqual({});
    expect(headersFor(routes, "/base/docs")).toEqual({ "x-docs": "1" });
    expect(headersFor(routes, "/base/docs/a/b")).toEqual({ "x-docs": "1" });
    expect(headersFor(routes, "/base/single/a/b")).toEqual({ "x-single": "1" });
  });

  it("skips rules without headers", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "/**": { cors: {}, headers: {} },
        "/hdr/**": { headers: { "x-hdr": "1" } },
      },
    });
    expect(routes.filter((r) => r.headers && Object.keys(r.headers).length === 0)).toEqual([]);
    expect(headersFor(routes, "/hdr/a")).toEqual({ "x-hdr": "1" });
  });

  it("adds the CORS headers of public asset dirs", async () => {
    const routes = await buildRoutes({
      baseURL: "/base/",
      routeRules: { "/**": { cors: {} } },
      publicAssets: [{ dir: "public", baseURL: "/build" }],
    });
    expect(headersFor(routes, "/base/build/a.js")).toEqual({
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "*",
    });
    expect(headersFor(routes, "/base/buildings")).toEqual({});
  });

  it("matches the most specific redirect first", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "/r/**": { redirect: { to: "/all/**", status: 302 } },
        "/r/special": { redirect: { to: "/special", status: 301 } },
        "/ext/**": { redirect: { to: "https://nitro.build/**", status: 302 } },
      },
    });
    expect(firstMatch(routes, "/r/special")?.headers?.Location).toBe("/special");
    const catchAll = firstMatch(routes, "/r/a/b")!;
    expect("/r/a/b".replace(new RegExp(catchAll.src!), catchAll.headers!.Location)).toBe(
      "/all/a/b"
    );
    const external = firstMatch(routes, "/ext/a")!;
    expect("/ext/a".replace(new RegExp(external.src!), external.headers!.Location)).toBe(
      "https://nitro.build/a"
    );
  });

  it("uses redirect targets as written with a baseURL", async () => {
    const routes = await buildRoutes({
      baseURL: "/base/",
      routeRules: {
        "/r/**": { redirect: { to: "/all/**", status: 302 } },
        "/r/special": { redirect: { to: "/special", status: 301 } },
        "/ext/**": { redirect: { to: "https://nitro.build/**", status: 302 } },
        "/cdn/**": { redirect: { to: "//cdn.nitro.build/**", status: 302 } },
      },
    });
    const resolve = (path: string) => {
      const route = firstMatch(routes, path)!;
      return path.replace(new RegExp(route.src!), route.headers!.Location);
    };
    expect(firstMatch(routes, "/base/r/special")?.headers?.Location).toBe("/special");
    expect(resolve("/base/r/a/b")).toBe("/all/a/b");
    expect(resolve("/base/ext/a")).toBe("https://nitro.build/a");
    expect(resolve("/base/cdn/a")).toBe("//cdn.nitro.build/a");
  });

  it("scopes method-scoped rules to their methods", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "GET /old/**": { redirect: { to: "/new/**", status: 302 } },
        "POST /form": { redirect: { to: "/thanks", status: 303 } },
        "/old/**": { redirect: { to: "/all", status: 302 } },
        "GET /hdr/**": { headers: { "x-get": "1" } },
        "/hdr/**": { headers: { "x-hdr": "1" } },
      },
    });
    const matches = (path: string) =>
      routes.filter((r) => r.src && !r.continue && new RegExp(r.src).test(path));
    expect(matches("/old/a").map((r) => [r.methods, r.headers?.Location])).toEqual([
      [["GET", "HEAD"], "/new/$1"],
      [undefined, "/all"],
      [undefined, undefined],
    ]);
    expect(matches("/form")[0]).toMatchObject({ methods: ["POST"], status: 303 });
    expect(
      routes.filter((r) => r.headers && r.continue && new RegExp(r.src!).test("/hdr/a"))
    ).toEqual([
      expect.objectContaining({ headers: { "x-hdr": "1" } }),
      expect.objectContaining({ headers: { "x-get": "1" }, methods: ["GET", "HEAD"] }),
    ]);
  });

  it("leaves a redirect with `redirect: false` paths to the server function", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "/old/**": { redirect: { to: "/new/**", status: 302 }, headers: { "x-old": "1" } },
        "/old/keep/**": { redirect: false },
        "/old/keep/not": { redirect: { to: "/not", status: 302 } },
        "/other/**": { redirect: { to: "/new/**", status: 302 } },
      },
    });
    expect(firstMatch(routes, "/old/keep/a")?.headers).toBeUndefined();
    expect(firstMatch(routes, "/old/a")?.headers).toBeUndefined();
    expect(headersFor(routes, "/old/a")).toEqual({ "x-old": "1" });
    expect(firstMatch(routes, "/old/keep/not")?.headers?.Location).toBe("/not");
    expect(firstMatch(routes, "/other/a")?.headers?.Location).toBe("/new/$1");
  });

  it("leaves a redirect that matches its own target to the server function", async () => {
    const routes = await buildRoutes({
      baseURL: "/base/",
      routeRules: {
        "/docs/**": { redirect: { to: "/base/docs/v2/**", status: 302 } },
        "/blog/**": { redirect: { to: "/blog/v2/**", status: 302 } },
        "/**": { redirect: { to: "https://example.com/**", status: 302 } },
      },
    });
    expect(firstMatch(routes, "/base/docs/v2/a")?.headers).toBeUndefined();
    expect(firstMatch(routes, "/base/docs/a")?.headers).toBeUndefined();
    expect(firstMatch(routes, "/base/blog/a")?.headers?.Location).toBe("/blog/v2/$1");
    // would take precedence over the skipped `/docs/**`
    expect(firstMatch(routes, "/base/a")?.headers).toBeUndefined();
  });

  it("writes no pattern that RE2 cannot express", async () => {
    const { dir, nitro } = await createNitro({
      routeRules: {
        "/a/**/{b}?": { redirect: { to: "/new", status: 302 } },
        "/**": { redirect: { to: "/all", status: 302 } },
        "/h/**/{b}?": { headers: { "x-h": "1" } },
      },
      handlers: [{ route: "/api/**/{b}?", handler: "handler.ts" }],
    });
    await writeEdgeOneConfig(nitro);
    const { routes } = JSON.parse(await readFile(join(dir, "server/config.json"), "utf8"));
    expect(routes.filter((r: Route) => r.src && /\(\?<|\(\?[=!]/.test(r.src))).toEqual([]);
    expect(firstMatch(routes, "/a/x")?.headers).toBeUndefined();
    expect(firstMatch(routes, "/api/x")).toBeDefined();
    expect(nitro.logger.warn).toHaveBeenCalledTimes(1);
    expect(nitro.logger.warn).toHaveBeenCalledWith(expect.stringContaining("/h/**/{b}?"));
  });

  it("fills in `**` in redirect targets like the runtime does", async () => {
    const routes = await buildRoutes({
      routeRules: {
        "/opt/:x/{b}?/**": { redirect: { to: "/new/**", status: 302 } },
        "/mid/**/b": { redirect: { to: "/new/**", status: 302 } },
      },
    });
    const resolve = (path: string) => {
      const route = firstMatch(routes, path)!;
      return path.replace(new RegExp(route.src!), route.headers!.Location);
    };
    expect(resolve("/opt/1/b/x/y")).toBe("/new/x/y");
    expect(resolve("/mid/x/b")).toBe("/new/mid/x/b");
  });
});

describe("sortRoutes", () => {
  it("ranks method-scoped keys by their path", () => {
    expect(sortRoutes(["/a/**", "GET /a/**", "POST /a/b", "/**"])).toEqual([
      "POST /a/b",
      "GET /a/**",
      "/a/**",
      "/**",
    ]);
  });

  it("ranks HEAD before GET for the same path", () => {
    expect(sortRoutes(["HEAD /a", "/a", "GET /a"])).toEqual(["HEAD /a", "GET /a", "/a"]);
  });
});

function headerRules(values: Record<string, string>, header = "x-test") {
  return Object.fromEntries(
    Object.entries(values).map(([route, value]) => [route, { headers: { [header]: value } }])
  );
}

/** The value of a header (`x-test`) that Cloudflare gives to a file: in file order, or in byte order once deployed. */
function resolveHeader(
  file: string,
  path: string,
  opts: { byteOrder?: boolean; header?: string } = {}
) {
  const header = (opts.header || "x-test").toLowerCase();
  const rules: { path: string; lines: string[] }[] = [];
  for (const line of file.split("\n")) {
    if (line.startsWith(" ")) {
      rules.at(-1)!.lines.push(line.trim().toLowerCase());
    } else {
      rules.push({ path: line, lines: [] });
    }
  }
  if (opts.byteOrder) {
    rules.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  }
  let values: string[] = [];
  for (const rule of rules) {
    const pattern = rule.path.replace("*", ".*").replace(/:[A-Za-z]\w*/g, "[^/]+");
    if (!new RegExp(`^${pattern}$`).test(path)) {
      continue;
    }
    if (rule.lines.includes(`! ${header}`)) {
      values = [];
    }
    values.push(
      ...rule.lines
        .filter((line) => line.startsWith(`${header}: `))
        .map((line) => line.slice(header.length + 2))
    );
  }
  return values.join(", ");
}
