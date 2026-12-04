import { mkdir, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "pathe";
import { build, copyPublicAssets, createNitro, prepare, prerender } from "nitro/builder";
import { afterAll, describe, expect, it } from "vitest";
import { isCaseInsensitiveFS } from "../../src/utils/fs.ts";
import { cleanupFixtures } from "./_utils.ts";

const fixtureDir = fileURLToPath(new URL("./fixture", import.meta.url));
const tmpDir = fileURLToPath(new URL("./.tmp", import.meta.url));

describe("prerender output collision", () => {
  afterAll(async () => {
    // Other test files prerender into `.tmp` at the same time
    await cleanupFixtures(["output", "output-case"]);
  });

  it("keeps the first route's output and warns instead of overwriting it", async () => {
    // the first two resolve to `other/index.html`, `/another` does not, and the
    // `/shell` pair resolves to one file with the same contents
    const { nitro, warnings, outDir } = await prerenderRoutes("output", [
      "/other",
      "/other/index.html",
      "/another",
      "/shell",
      "/shell/index.html",
    ]);

    const collisionWarnings = warnings.filter((w) => w.includes("both prerender to"));
    expect(collisionWarnings).toHaveLength(1);
    expect(collisionWarnings[0]).toContain("/other");
    expect(collisionWarnings[0]).toContain("/other/index.html");

    // only one of the two routes may claim the file, and it is the one rendered first
    const written = nitro._prerenderedRoutes!.filter((r) => r.fileName === "/other/index.html");
    expect(written).toHaveLength(1);
    expect(written[0].route).toBe("/other");

    // a route resolving to its own file is untouched
    expect(nitro._prerenderedRoutes!.map((r) => r.fileName)).toContain("/another/index.html");

    // routes rendering the same output to one file do not warn, and both count as written
    expect(warnings.filter((w) => w.includes("/shell"))).toHaveLength(0);
    const shell = nitro._prerenderedRoutes!.filter((r) => r.fileName === "/shell/index.html");
    expect(shell.map((r) => r.route)).toEqual(["/shell", "/shell/index.html"]);
    expect(await readFile(join(outDir, "public/shell/index.html"), "utf8")).toBe(
      `<!DOCTYPE html><html><body>shell</body></html>`
    );

    // and the file holds that route's render, whole
    const contents = await readFile(join(outDir, "public/other/index.html"), "utf8");
    expect(contents).toBe(`<!DOCTYPE html><html><body>rendered /other</body></html>`);
  }, 120_000);

  it("treats routes differing only in case as one file on a case-insensitive filesystem", async () => {
    const { nitro, warnings, outDir } = await prerenderRoutes("output-case", ["/Case", "/case"]);
    const collisionWarnings = warnings.filter((w) => w.includes("both prerender to"));
    const written = nitro._prerenderedRoutes!.map((r) => r.route);

    if (await isCaseInsensitiveFS(outDir)) {
      expect(collisionWarnings).toHaveLength(1);
      expect(written).toEqual(["/Case"]);
      expect(await readFile(join(outDir, "public/case/index.html"), "utf8")).toBe(
        `<!DOCTYPE html><html><body>rendered /Case</body></html>`
      );
    } else {
      expect(collisionWarnings).toHaveLength(0);
      expect(written).toEqual(["/Case", "/case"]);
    }
  }, 120_000);
});

async function prerenderRoutes(name: string, routes: string[]) {
  const outDir = join(tmpDir, name);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const nitro = await createNitro({
    rootDir: fixtureDir,
    preset: "static",
    output: { dir: outDir },
    prerender: {
      crawlLinks: false,
      // one at a time, so the route that claims the file is the first one listed
      concurrency: 1,
      routes,
    },
  });

  const warnings: string[] = [];
  nitro.logger.warn = ((...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  }) as typeof nitro.logger.warn;

  try {
    await prepare(nitro);
    await copyPublicAssets(nitro);
    await prerender(nitro);
    await build(nitro);
  } finally {
    await nitro.close();
  }

  return { nitro, warnings, outDir };
}
