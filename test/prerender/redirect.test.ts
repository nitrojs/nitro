import { readFile } from "node:fs/promises";
import { join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupFixtures, prerenderFixture } from "./_utils.ts";

describe("prerender redirects", () => {
  afterAll(async () => {
    await cleanupFixtures(["redirect-fixture"]);
  });

  it("follows internal redirects when link crawling is disabled", async () => {
    const generatedRoutes: string[] = [];
    const completedRoutes: string[] = [];
    const { nitro, outDir } = await prerenderFixture("redirect-fixture", {
      config: {
        prerender: {
          crawlLinks: false,
          routes: ["/redirect", "/nested/deep/redirect"],
        },
        hooks: {
          "prerender:generate"(route) {
            generatedRoutes.push(route.route);
          },
          "prerender:route"(route) {
            completedRoutes.push(route.route);
          },
        },
      },
    });

    const expectedRoutes = ["/nested/deep/redirect", "/nested/target/", "/redirect", "/target"];
    expect(nitro._prerenderedRoutes!.map((route) => route.route).sort()).toEqual(expectedRoutes);
    expect(generatedRoutes.sort()).toEqual(expectedRoutes);
    expect(completedRoutes.sort()).toEqual(expectedRoutes);
    expect(await readFile(join(outDir, "public/redirect/index.html"), "utf8")).toContain(
      "redirect /redirect"
    );
    expect(await readFile(join(outDir, "public/target/index.html"), "utf8")).toContain(
      "rendered /target"
    );
    expect(await readFile(join(outDir, "public/nested/target/index.html"), "utf8")).toContain(
      "rendered /nested/target/"
    );
  }, 120_000);

  it("skips external redirects and generates each route in a loop once", async () => {
    const { nitro } = await prerenderFixture("redirect-fixture", {
      config: {
        prerender: {
          crawlLinks: false,
          routes: ["/redirect/external", "/redirect/loop-a"],
        },
      },
    });

    expect(nitro._prerenderedRoutes!.map((route) => route.route).sort()).toEqual([
      "/redirect/external",
      "/redirect/loop-a",
      "/redirect/loop-b",
    ]);
  }, 120_000);
});
