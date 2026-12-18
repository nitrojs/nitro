import { readFile } from "node:fs/promises";
import { join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupFixtures, prerenderFixture } from "./_utils.ts";

describe("prerender cloudflare:* entry exports", () => {
  afterAll(async () => {
    await cleanupFixtures(["cloudflare-fixture"]);
  });

  it("prerenders when the server entry imports `cloudflare:workers`", async () => {
    const { outDir } = await prerenderFixture("cloudflare-fixture", {
      config: { preset: "cloudflare-module", compatibilityDate: "2026-07-01" },
    });
    expect(await readFile(join(outDir, "public/index.html"), "utf8")).toBe(
      `<!DOCTYPE html><html><body>prerendered</body></html>`
    );
    const entry = await readFile(join(outDir, "server/index.mjs"), "utf8");
    expect(entry).toContain("cloudflare:workers");
    expect(entry).not.toContain("not available during prerendering");
  }, 120_000);
});
