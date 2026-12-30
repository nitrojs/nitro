import { pathToFileURL } from "node:url";
import { join } from "pathe";
import type { Nitro } from "nitro/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanupFixtures, prerenderFixture } from "./_utils.ts";

// https://github.com/nitrojs/nitro/issues/5375
describe("prerender routes with percent-encoded characters", () => {
  const requested: Record<string, string | undefined> = {};
  let nitro: Nitro;
  let outDir: string;

  beforeAll(async () => {
    ({ nitro, outDir } = await prerenderFixture("reserved-escape-fixture", {
      config: {
        preset: "standard",
        serveStatic: true,
        prerender: { crawlLinks: true, routes: ["/", "/tags/c%2B%2B", "/search?q=a%26b"] },
        hooks: {
          "prerender:generate": (route) => {
            requested[route.fileName!] = /prerendered ([^<]*)/.exec(route.contents!)?.[1];
          },
        },
      },
    }));
  }, 120_000);

  afterAll(async () => {
    await cleanupFixtures(["reserved-escape-fixture"]);
  });

  it("requests the linked path and writes it to its decoded file name", () => {
    expect(requested).toMatchObject({
      "/tags/c++/index.html": "/tags/c%2B%2B",
      "/tags/c#/index.html": "/tags/c%23",
      "/tags/c%23/index.html": "/tags/c%2523",
      "/files/a%2Fb/index.html": "/files/a%2Fb",
      "/café/index.html": "/caf%C3%A9",
      "/a b/index.html": "/a%20b",
      "/50%/index.html": "/50%25",
      "/header#x/index.html": "/header%23x",
      "/wrapped#x/index.html": "/wrapped%23x",
      // relative links resolve against the requested path of their page
      "/rel%23x/child/index.html": "/rel%2523x/child",
      "/100%/child/index.html": "/100%25/child",
    });
    expect(Object.values(requested)).toContain("/search?q=a%26b");
    expect(nitro._prerenderedRoutes!.some((route) => route.route.includes("?"))).toBe(false);
  });

  it("serves the prerendered files at the paths they were rendered for", async () => {
    const { default: server } = await import(pathToFileURL(join(outDir, "server/index.mjs")).href);
    for (const path of [
      "/tags/c%23",
      "/tags/c%2523",
      "/tags/c%2B%2B",
      "/tags/c++",
      "/time/1%3A2",
      "/50%25",
    ]) {
      const res = await server.fetch(new Request(`http://localhost${path}`));
      const expected = path.replaceAll("+", "%2B");
      expect(await res.text()).toContain(`<body>prerendered ${expected}</body>`);
    }
    for (const path of ["/files/a%2Fb", "/files/a%2fb"]) {
      const res = await server.fetch(new Request(`http://localhost${path}`));
      expect(await res.text()).toContain(`<body>prerendered /files/a%2Fb</body>`);
    }
    // not prerendered: must not get the file of `/files/a%2Fb`
    const res = await server.fetch(new Request(`http://localhost/files/a/b`));
    expect(await res.text()).toContain(`<body>rendered /files/a/b</body>`);
  });

  it("removes a `baseURL` with escaped characters from file names", async () => {
    for (const [baseURL, encoded] of [
      ["/base%23/", "/base%23/"],
      ["/bäse/", "/b%C3%A4se/"],
    ]) {
      const files: Record<string, string | undefined> = {};
      await prerenderFixture("reserved-escape-fixture", {
        config: {
          baseURL,
          prerender: { crawlLinks: true, routes: ["/"] },
          hooks: {
            "prerender:generate": (route) => {
              files[route.fileName!] = /prerendered ([^<]*)/.exec(route.contents!)?.[1];
            },
          },
        },
      });
      expect(files).toMatchObject({
        "/tags/c#/index.html": `${encoded}tags/c%23`,
        "/café/index.html": `${encoded}caf%C3%A9`,
      });
    }
  }, 120_000);
});
