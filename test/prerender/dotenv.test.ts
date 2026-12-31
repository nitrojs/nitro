import { readFile } from "node:fs/promises";
import { join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupFixtures, prerenderFixture } from "./_utils.ts";

describe("prerender dotenv", () => {
  afterAll(async () => {
    await cleanupFixtures(["dotenv-fixture"]);
    delete process.env.NITRO_TEST_PRERENDER_DOTENV;
  });

  it("keeps the env files selected for the main build", async () => {
    const { outDir } = await prerenderFixture("dotenv-fixture", {
      dotenv: { fileName: ".env.production" },
    });
    expect(await readFile(join(outDir, "public/index.html"), "utf8")).toBe(
      `<!DOCTYPE html><html><body>production</body></html>`
    );
    expect(process.env.NITRO_TEST_PRERENDER_DOTENV).toBe("production");
  }, 120_000);
});
