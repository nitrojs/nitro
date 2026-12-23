import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { pkgDir } from "#nitro/meta";
import { afterAll, describe, expect, it } from "vitest";
import { createNitro, prepare, prerender } from "../../src/builder.ts";

const appFiles = {
  "package.json": JSON.stringify({ type: "module" }),
  "routes/index.cjs": `module.exports = () => ({ dep: require("dep").name });`,
  "routes/nested.ts": [
    `import dep from "dep";`,
    `import pkg from "pkg-cjs";`,
    `export default () => ({ ...pkg, sameInstance: pkg.dep === dep });`,
  ].join("\n"),
  "node_modules/dep/package.json": JSON.stringify({ name: "dep", version: "1.0.0" }),
  "node_modules/dep/index.js": `module.exports = { name: "dep" };`,
  "node_modules/pkg-cjs/package.json": JSON.stringify({ name: "pkg-cjs", version: "1.0.0" }),
  "node_modules/pkg-cjs/index.js": `module.exports = { dep: require("dep") };`,
};

// #5348: externals are absolute in dev and prerender, and `require()` does not accept URLs
describe("externals: untraced require() from bundled CommonJS", () => {
  const tmpDirs: string[] = [];
  afterAll(() => {
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["rolldown", "rollup"] as const)("prerenders with %s", async (builder) => {
    const rootDir = mkdtempSync(join(tmpdir(), "nitro externals-"));
    tmpDirs.push(rootDir);
    for (const [path, contents] of Object.entries(appFiles)) {
      mkdirSync(dirname(join(rootDir, path)), { recursive: true });
      writeFileSync(join(rootDir, path), contents);
    }
    symlinkSync(pkgDir, join(rootDir, "node_modules/nitro"), "junction");
    const nitro = await createNitro({
      rootDir,
      builder,
      serverDir: "./",
      preset: "standard",
      noExternals: ["pkg-cjs"],
      prerender: { routes: ["/", "/nested"], failOnError: true },
      logLevel: 0,
    });
    const responses: Record<string, unknown> = {};
    nitro.hooks.hook("prerender:route", (route) => {
      responses[route.route] = JSON.parse(route.contents!);
    });
    try {
      await prepare(nitro);
      await prerender(nitro);
    } finally {
      await nitro.close();
    }
    expect(responses).toEqual({
      "/": { dep: "dep" },
      "/nested": { dep: { name: "dep" }, sameInstance: true },
    });
  });
});
