import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { dirname, join } from "pathe";
import { pkgDir } from "#nitro/meta";
import { afterAll, describe, expect, it } from "vitest";
import { build, createDevServer, createNitro, prepare } from "../../src/builder.ts";
import { externals } from "../../src/build/plugins/externals.ts";

const tmpDirs: string[] = [];
afterAll(() => {
  for (const dir of tmpDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTmpProject(files: Record<string, string>) {
  const rootDir = mkdtempSync(join(tmpdir(), "nitro-dev-externals-"));
  tmpDirs.push(rootDir);
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(rootDir, path)), { recursive: true });
    writeFileSync(join(rootDir, path), contents);
  }
  symlinkSync(pkgDir, join(rootDir, "node_modules/nitro"), "junction");
  return rootDir;
}

describe("externals in dev (non-Node-compatible ESM dependencies, #5191)", () => {
  it("resolves plugin behavior for CJS, valid ESM, untyped ESM, and extensionless ESM", async () => {
    const dir = createTmpProject({
      "node_modules/cjs-with-comment/package.json": JSON.stringify({ name: "cjs-with-comment" }),
      "node_modules/cjs-with-comment/index.js": [
        "// import x from './missing'",
        `module.exports = "export default not-esm";`,
      ].join("\n"),
      "node_modules/valid-esm/package.json": JSON.stringify({
        name: "valid-esm",
        type: "module",
      }),
      "node_modules/valid-esm/index.js": `import { val } from "./sub.js"; export default val;`,
      "node_modules/valid-esm/sub.js": `export const val = "ok";`,
      "node_modules/dayjs/package.json": JSON.stringify({
        name: "dayjs",
        main: "dayjs.min.js",
      }),
      "node_modules/dayjs/esm/index.js": `import * as C from "./constant"; export default C.FORMAT;`,
      "node_modules/dayjs/esm/constant.js": `export const FORMAT = "YYYY-MM-DD";`,
      "node_modules/extensionless-esm/package.json": JSON.stringify({
        name: "extensionless-esm",
        type: "module",
      }),
      "node_modules/extensionless-esm/index.js": `export { x } from "./helper";`,
      "node_modules/extensionless-esm/helper.js": `export const x = 42;`,
      "node_modules/untyped-valid-esm/package.json": JSON.stringify({
        name: "untyped-valid-esm",
      }),
      "node_modules/untyped-valid-esm/index.js": `import { state } from "./sub.js"; export { state };`,
      "node_modules/untyped-valid-esm/sub.js": `export const state = {};`,
      "node_modules/cjs-type-esm/package.json": JSON.stringify({
        name: "cjs-type-esm",
        type: "commonjs",
      }),
      "node_modules/cjs-type-esm/index.js": `export const v = 1;`,
      "node_modules/percent-esm/package.json": JSON.stringify({
        name: "percent-esm",
      }),
      "node_modules/percent-esm/index.js": `import { v } from "./sub%23part.js"; export { v };`,
      "node_modules/percent-esm/sub#part.js": `export const v = "ok";`,
    });

    const plugin = externals({
      rootDir: dir,
      conditions: ["node", "import", "default"],
      exclude: [],
      include: [],
      trace: false,
    });
    const handler = (plugin.resolveId as { handler: Function }).handler;

    const resolveTo = (target: string) => ({
      resolve: async () => ({ id: join(dir, target) }),
    });

    // Valid CJS (even with comments/strings mentioning import/export) stays external
    const cjsPath = join(dir, "node_modules/cjs-with-comment/index.js");
    expect(
      await handler.call(
        resolveTo("node_modules/cjs-with-comment/index.js"),
        "cjs-with-comment",
        undefined,
        {}
      )
    ).toMatchObject({
      external: true,
      id: pathToFileURL(cjsPath).href,
    });

    // Valid Node ESM ("type": "module" + explicit extensions) stays external
    const validEsmPath = join(dir, "node_modules/valid-esm/index.js");
    expect(
      await handler.call(resolveTo("node_modules/valid-esm/index.js"), "valid-esm", undefined, {})
    ).toMatchObject({
      external: true,
      id: pathToFileURL(validEsmPath).href,
    });

    // Extensionless untyped `.js` ESM (dayjs/esm) must NOT be externalized
    const dayjsPath = join(dir, "node_modules/dayjs/esm/index.js");
    const dayjsRes = await handler.call(
      resolveTo("node_modules/dayjs/esm/index.js"),
      "dayjs/esm",
      undefined,
      {}
    );
    expect(dayjsRes.external).not.toBe(true);
    expect(dayjsRes.id).toBe(dayjsPath);

    // Typed ESM with extensionless relative imports must NOT be externalized
    const extlessPath = join(dir, "node_modules/extensionless-esm/index.js");
    const extlessRes = await handler.call(
      resolveTo("node_modules/extensionless-esm/index.js"),
      "extensionless-esm",
      undefined,
      {}
    );
    expect(extlessRes.external).not.toBe(true);
    expect(extlessRes.id).toBe(extlessPath);

    // Valid untyped `.js` ESM (Node default module syntax detection) stays external
    const untypedPath = join(dir, "node_modules/untyped-valid-esm/index.js");
    expect(
      await handler.call(
        resolveTo("node_modules/untyped-valid-esm/index.js"),
        "untyped-valid-esm",
        undefined,
        {}
      )
    ).toMatchObject({
      external: true,
      id: pathToFileURL(untypedPath).href,
    });

    // Explicit `"type": "commonjs"` `.js` containing ESM must NOT be externalized
    const cjsTypeEsmPath = join(dir, "node_modules/cjs-type-esm/index.js");
    const cjsTypeEsmRes = await handler.call(
      resolveTo("node_modules/cjs-type-esm/index.js"),
      "cjs-type-esm",
      undefined,
      {}
    );
    expect(cjsTypeEsmRes.external).not.toBe(true);
    expect(cjsTypeEsmRes.id).toBe(cjsTypeEsmPath);

    // Percent-encoded relative ESM specifiers resolve as URLs before checking files
    const percentEsmPath = join(dir, "node_modules/percent-esm/index.js");
    expect(
      await handler.call(
        resolveTo("node_modules/percent-esm/index.js"),
        "percent-esm",
        undefined,
        {}
      )
    ).toMatchObject({
      external: true,
      id: pathToFileURL(percentEsmPath).href,
    });

    // CommonJS plugin proxy (`meta.commonjs.resolved`) preserves rawResolved when inlined
    const cjsProxy = {
      id: `${dayjsPath}?commonjs-proxy`,
      meta: { commonjs: { resolved: { id: dayjsPath } } },
    };
    expect(await handler.call({ resolve: async () => cjsProxy }, "dayjs/esm", undefined, {})).toBe(
      cjsProxy
    );
  });

  it.each([(process.env.NITRO_BUILDER as "rollup" | "rolldown" | "rspack") || "rolldown"])(
    "inlines dayjs/esm-style packages while keeping valid externals in nitro-dev (%s)",
    async (builder) => {
      const rootDir = createTmpProject({
        "package.json": JSON.stringify({ type: "module" }),
        "nitro.config.ts": `export default {};`,
        "routes/index.ts": [
          `import { defineHandler } from "nitro/h3";`,
          `import dayjs from "dayjs/esm";`,
          `import utc from "dayjs/esm/plugin/utc";`,
          `import validCjs from "valid-cjs";`,
          `import validEsm from "valid-esm";`,
          `import { state as counterState } from "counter";`,
          `import { same as isSameCounter } from "bridge";`,
          `export default defineHandler(async () => {`,
          `  const dyn = (await import("dayjs/esm")).default;`,
          `  return {`,
          `    dayjs: dayjs("2025-01-01"),`,
          `    dyn: dyn("2025-01-02"),`,
          `    utc: utc(),`,
          `    validCjs,`,
          `    validEsm,`,
          `    sharedIdentity: isSameCounter(counterState),`,
          `  };`,
          `});`,
        ].join("\n"),
        "node_modules/dayjs/package.json": JSON.stringify({
          name: "dayjs",
          version: "1.11.23",
          main: "dayjs.min.js",
        }),
        "node_modules/dayjs/dayjs.min.js": `module.exports = (v) => v;`,
        "node_modules/dayjs/esm/index.js": [
          `import * as C from "./constant";`,
          `import U from "./utils";`,
          `export default function dayjs(d) { return U(d, C.FORMAT); }`,
        ].join("\n"),
        "node_modules/dayjs/esm/constant.js": `export const FORMAT = "YYYY-MM-DD";`,
        "node_modules/dayjs/esm/utils/index.js": `export default (d, f) => d + ":" + f;`,
        "node_modules/dayjs/esm/plugin/utc/index.js": [
          `import * as C from "../../constant";`,
          `export default () => "utc:" + C.FORMAT;`,
        ].join("\n"),
        "node_modules/valid-cjs/package.json": JSON.stringify({
          name: "valid-cjs",
          version: "1.0.0",
        }),
        "node_modules/valid-cjs/index.js": `module.exports = "cjs-ok";`,
        "node_modules/valid-esm/package.json": JSON.stringify({
          name: "valid-esm",
          version: "1.0.0",
          type: "module",
        }),
        "node_modules/valid-esm/index.js": `import { tag } from "./tag.js"; export default tag;`,
        "node_modules/valid-esm/tag.js": `export const tag = "esm-ok";`,
        "node_modules/counter/package.json": JSON.stringify({
          name: "counter",
          version: "1.0.0",
        }),
        "node_modules/counter/index.js": `export const state = {};`,
        "node_modules/bridge/package.json": JSON.stringify({
          name: "bridge",
          version: "1.0.0",
          type: "module",
        }),
        "node_modules/bridge/index.js": `import { state } from "counter"; export function same(other) { return state === other; }`,
      });

      const nitro = await createNitro({
        rootDir,
        serverDir: ".",
        dev: true,
        preset: "nitro-dev",
        compatibilityDate: "latest",
        builder,
        logLevel: 0,
      });
      const server = await createDevServer(nitro).listen({ port: 0 });
      try {
        await prepare(nitro);
        const ready = new Promise<void>((resolve) => {
          nitro.hooks.hook("dev:reload", () => resolve());
        });
        await build(nitro);
        await ready;

        const res = await fetch(new URL("/", server.url));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
          dayjs: "2025-01-01:YYYY-MM-DD",
          dyn: "2025-01-02:YYYY-MM-DD",
          utc: "utc:YYYY-MM-DD",
          validCjs: "cjs-ok",
          validEsm: "esm-ok",
          sharedIdentity: true,
        });

        const built = readFileSync(join(nitro.options.output.serverDir, "index.mjs"), "utf8");
        expect(built).toMatch(/from\s+["']file:\/\/[^"']*valid-cjs\/index\.js["']/);
        expect(built).toMatch(/from\s+["']file:\/\/[^"']*valid-esm\/index\.js["']/);
        expect(built).not.toMatch(/from\s+["']file:\/\/[^"']*dayjs\/esm\//);
      } finally {
        await server.close();
        await nitro.close();
      }
    }
  );
});
