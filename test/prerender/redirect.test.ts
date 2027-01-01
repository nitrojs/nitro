import { access, readFile } from "node:fs/promises";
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

  it("normalizes redirect targets before ignore and routeRules checks", async () => {
    const generated: { route: string; contents?: string }[] = [];
    const completed: string[] = [];
    const { nitro, outDir } = await prerenderFixture("redirect-fixture", {
      config: {
        prerender: {
          crawlLinks: false,
          ignore: ["/admin"],
          routes: ["/redirect/dot-ignore", "/redirect/encoded-dot-ignore", "/redirect/dot-rule"],
        },
        routeRules: {
          "/blocked": { prerender: false },
        },
        hooks: {
          "prerender:generate"(route) {
            generated.push({ route: route.route, contents: route.contents });
          },
          "prerender:route"(route) {
            completed.push(route.route);
          },
        },
      },
    });

    const expectedRoutes = [
      "/redirect/dot-ignore",
      "/redirect/dot-rule",
      "/redirect/encoded-dot-ignore",
    ];
    expect(generated.some((route) => route.contents?.includes("SECRET_"))).toBe(false);
    expect(nitro._prerenderedRoutes!.map((route) => route.route).sort()).toEqual(expectedRoutes);
    expect(generated.map((route) => route.route).sort()).toEqual(expectedRoutes);
    expect(completed.sort()).toEqual(expectedRoutes);
    for (const file of ["admin/index.html", "blocked/index.html"]) {
      await expect(access(join(outDir, "public", file))).rejects.toThrow();
    }
  }, 120_000);

  it("skips redirect locations that resolve to an external host", async () => {
    const generated: { route: string; contents?: string }[] = [];
    const { nitro, outDir } = await prerenderFixture("redirect-fixture", {
      config: {
        prerender: {
          crawlLinks: false,
          routes: ["/redirect/triple-slash"],
        },
        hooks: {
          "prerender:generate"(route) {
            generated.push({ route: route.route, contents: route.contents });
          },
        },
      },
    });

    expect(generated.some((route) => route.contents?.includes("SECRET_"))).toBe(false);
    expect(nitro._prerenderedRoutes!.map((route) => route.route)).toEqual([
      "/redirect/triple-slash",
    ]);
    expect(generated.map((route) => route.route)).toEqual(["/redirect/triple-slash"]);
    expect(generated[0].contents).toContain("redirect /redirect/triple-slash");
    await expect(
      access(join(outDir, "public/external.example/admin/index.html"))
    ).rejects.toThrow();
  }, 120_000);
});
