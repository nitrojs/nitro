import { readFile } from "node:fs/promises";
import { join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupFixtures, prerenderFixture } from "./_utils.ts";

// https://github.com/nitrojs/nitro/issues/5375
describe("prerender routes with percent-encoded characters", () => {
  afterAll(async () => {
    await cleanupFixtures(["reserved-escape-fixture"]);
  });

  it("requests the path that was linked or configured", async () => {
    const contents: Record<string, string | undefined> = {};
    const { outDir } = await prerenderFixture("reserved-escape-fixture", {
      config: {
        prerender: {
          crawlLinks: true,
          routes: ["/", "/tags/c%2B%2B", "/search?q=a%26b"],
        },
        hooks: {
          "prerender:generate": (route) => {
            contents[route.route] = /rendered ([^<]*)/.exec(route.contents!)?.[1];
          },
        },
      },
    });

    expect(contents).toEqual({
      "/": undefined,
      "/tags/c%2B%2B": "/tags/c%2B%2B",
      "/search?q=a%26b": "/search?q=a%26b",
      "/tags/c%23": "/tags/c%23",
      "/files/a%2Fb": "/files/a%2Fb",
      "/café": "/caf%C3%A9",
      "/a b": "/a%20b",
      "/50%": "/50%25",
      "/raw%23x": "/raw%2523x",
      // relative links resolve against the requested path of their page
      "/rel%23x/": "/rel%2523x/",
      "/rel%23x/child": "/rel%2523x/child",
      "/100%/": "/100%25/",
      "/100%/child": "/100%25/child",
    });
    expect(await readFile(join(outDir, "public/tags/c%23/index.html"), "utf8")).toContain(
      "rendered /tags/c%23<"
    );
  }, 120_000);
});
