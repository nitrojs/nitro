import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { glob, readFile, rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createNitro, build, prepare } from "nitro/builder";

// #4171: a `require()` of an SSR external from bundled CommonJS must resolve to the copy Nitro bundles
describe("vite: require of SSR externals", () => {
  const rootDir = fileURLToPath(new URL("./require-external-fixture", import.meta.url));
  const outDir = join(rootDir, ".tmp/output");

  it("build", async () => {
    await rm(outDir, { recursive: true, force: true });
    const nitro = await createNitro({
      rootDir,
      output: { dir: outDir },
      builder: "vite",
      // @ts-expect-error for testing
      __vitePkg__: process.env.NITRO_VITE_PKG,
    });
    await prepare(nitro);
    await build(nitro);
    await nitro.close();
  });

  it("does not leave a runtime require in the output", async () => {
    for await (const file of glob("**/*.mjs", { cwd: join(outDir, "server") })) {
      const code = await readFile(join(outDir, "server", file), "utf8");
      expect(code, file).not.toMatch(/require\("@fixture\/require-external-(dep|lazy)"\)/);
    }
  });

  it("shares a single instance of the dependency", async () => {
    expect(await fetchJSON("/")).toMatchObject({ sameInstance: true });
  });

  // #5164 (the CommonJS plugin of rollup hoists external requires in Vite 7)
  it.skipIf(process.env.NITRO_VITE_PKG === "vite7")(
    "does not evaluate a lazily required dependency before the call",
    async () => {
      expect(await fetchJSON("/")).toMatchObject({ lazyEvaluated: false });
      expect(await fetchJSON("/lazy")).toEqual({ value: "lazy" });
      expect(await fetchJSON("/")).toMatchObject({ lazyEvaluated: true });
    }
  );

  it("prerenders a route requiring a dependency lazily", async () => {
    const body = await readFile(join(outDir, "public/lazy"), "utf8");
    expect(JSON.parse(body)).toEqual({ value: "lazy" });
  });

  async function fetchJSON(path: string) {
    const { fetch } = await import(join(outDir, "server/index.mjs")).then((m) => m.default);
    const res = await fetch(new Request(new URL(path, "http://localhost")));
    return res.json();
  }
});
