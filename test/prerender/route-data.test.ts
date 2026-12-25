import { readFile } from "node:fs/promises";
import { join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupFixtures, prerenderFixture } from "./_utils.ts";

const html = "<h1>changed</h1>";

describe("prerender route data", () => {
  afterAll(async () => {
    await cleanupFixtures(["fixture"]);
  });

  it("holds only the contents set in a hook", async () => {
    const data: Record<string, string> = {};
    const { outDir } = await prerenderFixture("fixture", {
      config: {
        prerender: { crawlLinks: false, routes: ["/contents", "/data", "/untouched"] },
        hooks: {
          "prerender:generate"(route) {
            if (route.route === "/contents") {
              route.contents = html;
            } else if (route.route === "/data") {
              route.data = new TextEncoder().encode(html).buffer;
            }
          },
          "prerender:route"(route) {
            data[route.route] = new TextDecoder().decode(route.data);
          },
        },
      },
    });

    expect(data["/contents"]).toBe(html);
    expect(data["/data"]).toBe(html);
    expect(data["/untouched"]).toContain("rendered /untouched");
    expect(await readFile(join(outDir, "public/contents/index.html"), "utf8")).toBe(html);
  }, 120_000);
});
