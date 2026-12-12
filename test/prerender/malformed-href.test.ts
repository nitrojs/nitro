import { readFile } from "node:fs/promises";
import { join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupFixtures, prerenderFixture } from "./_utils.ts";

describe("prerender malformed links", () => {
  afterAll(async () => {
    await cleanupFixtures(["malformed-href-fixture"]);
  });

  it("skips a crawled link it cannot decode and still crawls the page", async () => {
    const { nitro, outDir } = await prerenderFixture("malformed-href-fixture", {
      config: { prerender: { crawlLinks: true, routes: ["/"], failOnError: true } },
    });

    expect(nitro._prerenderedRoutes!.map((route) => route.route)).toEqual(["/", "/about"]);
    expect(await readFile(join(outDir, "public/index.html"), "utf8")).toContain(
      `<a href="/price/100%">price</a>`
    );
  }, 120_000);
});
