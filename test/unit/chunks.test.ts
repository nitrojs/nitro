import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import commonjs from "@rollup/plugin-commonjs";
import { dirname, join } from "pathe";
import { rolldown, type OutputChunk } from "rolldown";
import { rollup } from "rollup";
import { describe, expect, it } from "vitest";
import type { Nitro } from "nitro/types";
import {
  NODE_MODULES_RE,
  libChunkName,
  libChunksGroup,
  libManualChunks,
  pathToPkgName,
  createChunkNames,
  invalidateChunkNameCache,
  getChunkName,
  routeToFsPath,
} from "../../src/build/chunks.ts";

function createChunk(name: string, moduleIds: string[]): { name: string; moduleIds: string[] } {
  return { name, moduleIds };
}

function createNitro(overrides: Partial<Nitro> = {}): Nitro {
  return {
    options: { buildDir: "/build", tasks: {}, experimental: {}, ...overrides.options },
    routing: {
      routes: { routes: [] },
      ...overrides.routing,
    },
    ...overrides,
  } as unknown as Nitro;
}

describe("NODE_MODULES_RE", () => {
  it.each([
    ["/foo/node_modules/bar/index.js", true],
    ["node_modules/bar/index.js", true],
    ["node_modules\\bar\\index.js", true],
    ["/foo/node_modules/nitro/dist/index.js", false],
    ["/foo/node_modules/nitro-nightly/dist/index.js", false],
    ["/foo/node_modules/.nitro", false],
    ["/foo/node_modules/.cache", false],
    ["/foo/src/bar.js", false],
  ])("%s → %s", (path, expected) => {
    expect(NODE_MODULES_RE.test(path)).toBe(expected);
  });
});

describe("pathToPkgName", () => {
  it.each([
    ["/foo/node_modules/express/index.js", "express"],
    ["/foo/node_modules/@h3/core/index.js", "@h3/core"],
    ["C:\\proj\\node_modules\\express\\index.js", "express"],
    ["C:\\proj\\node_modules\\@h3\\core\\index.js", "@h3\\core"],
    ["/node_modules/nitro-nightly/dist/index.js", "nitro"],
    ["/node_modules/a/node_modules/b/index.js", "b"],
    ["/foo/src/bar.js", undefined],
  ])("%s → %s", (path, expected) => {
    expect(pathToPkgName(path)).toBe(expected);
  });
});

describe("libChunkName", () => {
  it.each([
    ["/node_modules/express/index.js", "_libs/express"],
    ["/node_modules/@h3/core/index.js", "_libs/@h3/core"],
    ["/src/utils/foo.ts", undefined],
    ["/node_modules/nitro-nightly/dist/index.js", "_libs/nitro"],
  ])("%s → %s", (id, expected) => {
    expect(libChunkName(id)).toBe(expected);
  });
});

describe("libChunksGroup", () => {
  it("has a non-enumerable debugName", () => {
    const group = libChunksGroup(createNitro());
    expect(group.test).toBe(NODE_MODULES_RE);
    expect(group.name("/node_modules/express/index.js")).toBe("_libs/express");
    expect((group as { debugName?: string }).debugName).toBe("libs");
    expect(Object.keys(group)).toEqual(["test", "name", "entriesAware"]);
    expect(group.entriesAware).toBe(true);
  });

  it("can opt out of entriesAware with experimental.entriesAwareLibChunks", () => {
    const nitro = createNitro();
    nitro.options.experimental.entriesAwareLibChunks = false;
    expect(libChunksGroup(nitro).entriesAware).toBe(false);
  });

  it.each([
    ["keeps a lazy chunk's packages out of the entry's imports", undefined, ["small"]],
    [
      "loads a lazy chunk's packages from the entry when opted out",
      false as const,
      ["small", "big"],
    ],
  ])("%s", async (_, entriesAwareLibChunks, expected) => {
    const nitro = createNitro();
    nitro.options.experimental.entriesAwareLibChunks = entriesAwareLibChunks;
    const dir = mkdtempSync(join(tmpdir(), "nitro-lib-chunks-"));
    const files = {
      "node_modules/small/package.json": `{ "name": "small", "type": "module", "main": "index.js" }`,
      "node_modules/small/index.js": `export const small = "small";`,
      "node_modules/big/package.json": `{ "name": "big", "type": "module", "main": "index.js" }`,
      "node_modules/big/index.js": `import { small } from "small"; export const big = small + "-big";`,
      "entry.mjs": `import { small } from "small"; export default [small, () => import("./lazy.mjs")];`,
      "lazy.mjs": `import { big } from "big"; export default big;`,
    };
    try {
      for (const [path, code] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), code);
      }
      const bundle = await rolldown({ input: join(dir, "entry.mjs"), cwd: dir });
      const { output } = await bundle.generate({
        format: "esm",
        chunkFileNames: (chunk) => getChunkName(chunk, nitro),
        codeSplitting: { groups: [libChunksGroup(nitro)] },
      });
      const chunks = new Map(output.map((chunk) => [chunk.fileName, chunk]));
      const loaded = new Set<string>();
      const load = (fileName: string) => {
        const chunk = chunks.get(fileName);
        if (chunk?.type !== "chunk" || loaded.has(fileName)) return;
        loaded.add(fileName);
        chunk.imports.forEach(load);
      };
      const entry = output.find((item) => item.type === "chunk" && item.isEntry);
      expect(entry).toBeDefined();
      load(entry!.fileName);
      const packages = [...loaded].flatMap((fileName) =>
        Object.keys((chunks.get(fileName) as OutputChunk).modules).map((id) => pathToPkgName(id))
      );
      expect(packages.filter(Boolean).sort()).toEqual([...expected].sort());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("libManualChunks", () => {
  it("skips modules only loaded by plugins before being externalized", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nitro-manual-chunks-"));
    const files = {
      "node_modules/pkg/index.js": `export const version = 1; export { pkg } from "./pkg.js";`,
      "node_modules/pkg/pkg.js": `export const pkg = "pkg";`,
      "node_modules/lib/index.js": `export const lib = "lib";`,
      "entry.mjs": `import { pkg } from "pkg"; import { lib } from "lib"; export default [pkg, lib];`,
    };
    try {
      for (const [path, code] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), code);
      }
      const bundle = await rollup({
        input: join(dir, "entry.mjs"),
        plugins: [
          {
            name: "load-then-externalize",
            async resolveId(id) {
              if (id === "pkg") {
                // Like the commonjs plugin probing a module that `nitro:externals` then externalizes
                await this.load({ id: join(dir, "node_modules/pkg/index.js") });
                return { id, external: true };
              }
              if (id === "lib") {
                return join(dir, "node_modules/lib/index.js");
              }
            },
          },
        ],
      });
      const { output } = await bundle.generate({
        format: "esm",
        chunkFileNames: "[name].mjs",
        manualChunks: libManualChunks,
      });
      expect(output.map((chunk) => chunk.fileName).sort()).toEqual(["_libs/lib.mjs", "entry.js"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps commonjs helpers out of library chunks (nitrojs/nitro#4053)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nitro-manual-chunks-"));
    const files = {
      "node_modules/a/package.json": `{ "name": "a", "main": "index.js" }`,
      "node_modules/a/index.js": `const b = require("b"); module.exports = [b, typeof global];`,
      "node_modules/b/package.json": `{ "name": "b", "main": "index.js" }`,
      "node_modules/b/index.js": `module.exports = typeof global;`,
      "entry.mjs": `import a from "a"; export default a;`,
    };
    try {
      for (const [path, code] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), code);
      }
      const bundle = await rollup({
        input: join(dir, "entry.mjs"),
        plugins: [
          {
            name: "resolve-node-modules",
            resolveId(id) {
              if (id === "a" || id === "b") {
                return join(dir, `node_modules/${id}/index.js`);
              }
            },
          },
          (commonjs as unknown as typeof commonjs.default)(),
        ],
      });
      const { output } = await bundle.generate({
        format: "esm",
        chunkFileNames: "[name].mjs",
        manualChunks: libManualChunks,
      });
      const imports = Object.fromEntries(
        output.flatMap((chunk) => (chunk.type === "chunk" ? [[chunk.fileName, chunk.imports]] : []))
      );
      expect(imports["_runtime.mjs"]).toEqual([]);
      expect(imports["_libs/b.mjs"]).toEqual(["_runtime.mjs"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("routeToFsPath", () => {
  it.each([
    ["/api/hello", "api/hello"],
    ["/api/users/:id", "api/users/[id]"],
    ["/", "index"],
    ["/api/users/:id/posts/*", "api/users/[id]/posts/[...]"],
    ["/api/files/:path(.*)", "api/files/[...path]"],
    [String.raw`/example\:action/\*`, "example_action/_"],
  ])("%s → %s", (route, expected) => {
    expect(routeToFsPath(route)).toBe(expected);
  });
});

describe("getChunkName", () => {
  const nitro = createNitro();

  it.each<[string, { name: string; moduleIds: string[] }, string]>([
    ["rolldown-runtime", createChunk("rolldown-runtime", []), "_runtime.mjs"],
    ["_ chunks are preserved", createChunk("_shared", ["/src/foo.ts"]), "_shared.mjs"],
    [
      "~ in non-library chunk names is preserved",
      createChunk("_shared~index~api-hello", ["/src/foo.ts"]),
      "_shared~index~api-hello.mjs",
    ],
    [
      "entriesAware library subgroup with non-library modules keeps the group name",
      createChunk("_libs/foo~index~api-hello", ["/node_modules/foo/index.js", "/src/foo.ts"]),
      "_libs/foo.mjs",
    ],
    [
      "entriesAware library subgroup keeps the group name",
      createChunk("_libs/vendor~index~x1y2z3", [
        "/node_modules/some-very-long-package-name/index.js",
        "/node_modules/another-very-long-name/index.js",
      ]),
      "_libs/vendor+[...].mjs",
    ],
    [
      "all node_modules (sorted a-z)",
      createChunk("vendor", ["/node_modules/express/index.js", "/node_modules/h3/dist/index.mjs"]),
      "_libs/express+h3.mjs",
    ],
    [
      "single node_modules package",
      createChunk("vendor", ["/node_modules/a/index.js"]),
      "_libs/a.mjs",
    ],
    [
      "node_modules names exceed 30 chars",
      createChunk("_libs/vendor", [
        "/node_modules/some-very-long-package-name/index.js",
        "/node_modules/another-very-long-name/index.js",
      ]),
      "_libs/vendor+[...].mjs",
    ],
    [
      "3 node_modules sorted a-z",
      createChunk("vendor", [
        "/node_modules/zod/index.js",
        "/node_modules/ab/index.js",
        "/node_modules/h3/dist/index.mjs",
      ]),
      "_libs/ab+h3+zod.mjs",
    ],
    [
      "scoped packages use __ separator",
      createChunk("vendor", ["/node_modules/@h3/core/index.js", "/node_modules/defu/index.js"]),
      "_libs/defu+h3__core.mjs",
    ],
    ["empty moduleIds (vacuous every())", createChunk("my-chunk", []), "_libs/_.mjs"],
    [
      "virtual:raw modules",
      createChunk("raw", ["\0virtual:raw:foo", "#virtual:raw:bar"]),
      "_raw/[name].mjs",
    ],
    ["all virtual modules", createChunk("virt", ["\0something", "#other"]), "_virtual/[name].mjs"],
    ["wasm modules", createChunk("wasm", ["/src/module.wasm"]), "_wasm/[name].mjs"],
    [
      "vite/services modules",
      createChunk("ssr", ["/vite/services/component.js"]),
      "_ssr/[name].mjs",
    ],
    ["buildDir modules", createChunk("build", ["/build/generated.js"]), "_build/[name].mjs"],
    [
      "mixed virtual + wasm",
      createChunk("mixed", ["\0virtual:something", "/src/module.wasm"]),
      "_wasm/[name].mjs",
    ],
    ["fallback to _chunks", createChunk("misc", ["/src/utils/helper.ts"]), "_chunks/[name].mjs"],
  ])("%s → %s", (_label, chunk, expected) => {
    expect(getChunkName(chunk, nitro)).toBe(expected);
  });

  it("returns _routes/<path>.mjs for route handler", () => {
    const n = createNitro({
      routing: {
        routes: {
          routes: [{ data: [{ route: "/api/hello", handler: "/src/routes/api/hello.ts" }] }],
        },
      },
    } as any);
    expect(getChunkName(createChunk("route", ["/src/routes/api/hello.ts"]), n)).toBe(
      "_routes/api/hello.mjs"
    );
  });

  it.each([
    ["rolldown", "_routes/api/users/[id].mjs"],
    ["rollup", "_routes/api/users/%5Bid%5D.mjs"],
    ["vite", "_routes/api/users/[id].mjs"],
    ["rspack", "_routes/api/users/_id_.mjs"],
  ])("returns _routes/<path>.mjs for dynamic route (%s)", (builder, expected) => {
    const n = createNitro({
      options: { builder },
      routing: {
        routes: {
          routes: [
            {
              data: [{ route: "/api/users/:id", handler: "/src/routes/api/users/[id].ts" }],
            },
          ],
        },
      },
    } as any);
    expect(getChunkName(createChunk("route", ["/src/routes/api/users/[id].ts"]), n)).toBe(expected);
  });

  it.each([
    ["rolldown", "_routes/api/applications/[id]/context.mjs"],
    ["rollup", "_routes/api/applications/%5Bid%5D/context.mjs"],
    ["rspack", "_routes/api/applications/_id_/context.mjs"],
  ])("returns _routes/<path>.mjs for nested dynamic route (%s)", (builder, expected) => {
    const n = createNitro({
      options: { builder },
      routing: {
        routes: {
          routes: [
            {
              data: [
                {
                  route: "/api/applications/:id/context",
                  handler: "/src/routes/api/applications/[id]/context.ts",
                },
              ],
            },
          ],
        },
      },
    } as any);
    expect(
      getChunkName(createChunk("route", ["/src/routes/api/applications/[id]/context.ts"]), n)
    ).toBe(expected);
  });

  it("matches Windows module paths with handlers", () => {
    const n = createNitro({
      options: {
        buildDir: "C:/app/.nitro",
        tasks: { "db:migrate": { handler: "C:/app/tasks/migrate.ts" } },
      },
      routing: {
        routes: {
          routes: [{ data: [{ route: "/api/hello", handler: "C:/app/routes/api/hello.ts" }] }],
        },
      },
    } as any);
    const chunkName = (id: string) => getChunkName(createChunk("chunk", [id]), n);
    expect(chunkName(String.raw`C:\app\routes\api\hello.ts`)).toBe("_routes/api/hello.mjs");
    expect(chunkName(String.raw`C:\app\tasks\migrate.ts`)).toBe("_tasks/[name].mjs");
    expect(chunkName(String.raw`C:\app\.nitro\generated.mjs`)).toBe("_build/[name].mjs");
  });

  it("returns _routes/index.mjs for root route", () => {
    const n = createNitro({
      routing: {
        routes: {
          routes: [{ data: [{ route: "/", handler: "/src/routes/index.ts" }] }],
        },
      },
    } as any);
    expect(getChunkName(createChunk("route", ["/src/routes/index.ts"]), n)).toBe(
      "_routes/index.mjs"
    );
  });

  it("returns _tasks/[name].mjs for task handler", () => {
    const n = createNitro({
      options: {
        buildDir: "/build",
        tasks: { "db:migrate": { handler: "/src/tasks/migrate.ts" } },
      },
    } as any);
    expect(getChunkName(createChunk("task", ["/src/tasks/migrate.ts"]), n)).toBe(
      "_tasks/[name].mjs"
    );
  });

  it("handles route data objects and merged handler arrays", () => {
    const n = createNitro({
      routing: {
        routes: {
          routes: [{ data: { route: "/single", handler: "/src/routes/single.ts" } }],
        },
      },
    } as any);
    const chunkNames = createChunkNames(n);

    expect(chunkNames.getChunkName(createChunk("route", ["/src/routes/single.ts"]))).toBe(
      "_routes/single.mjs"
    );

    n.routing.routes.routes.splice(0, 1, {
      data: [
        { route: "/other", handler: "/src/routes/other.ts" },
        { route: "/wanted", handler: "/src/routes/wanted.ts" },
      ],
    } as any);
    chunkNames.buildStart();
    expect(chunkNames.getChunkName(createChunk("route", ["/src/routes/wanted.ts"]))).toBe(
      "_routes/wanted.mjs"
    );
  });

  it("keeps direct chunk naming correct across in-place handler mutations", () => {
    const n = createNitro({
      options: { buildDir: "/build", tasks: {} },
      routing: { routes: { routes: [] } },
    } as any);

    n.routing.routes.routes.push({
      data: [{ route: "/api/new", handler: "/src/routes/new.ts" }],
    } as any);
    Object.assign(n.options.tasks, { new: { handler: "/src/tasks/new.ts" } });
    expect(getChunkName(createChunk("route", ["/src/routes/new.ts"]), n)).toBe(
      "_routes/api/new.mjs"
    );
    expect(getChunkName(createChunk("task", ["/src/tasks/new.ts"]), n)).toBe("_tasks/[name].mjs");

    n.routing.routes.routes.splice(0, 1);
    delete n.options.tasks.new;
    expect(getChunkName(createChunk("route", ["/src/routes/new.ts"]), n)).toBe(
      "_chunks/[name].mjs"
    );
    expect(getChunkName(createChunk("task", ["/src/tasks/new.ts"]), n)).toBe("_chunks/[name].mjs");
  });

  it("invalidates cached handlers without depending on plugin retention", () => {
    const n = createNitro({
      routing: {
        routes: { routes: [{ data: [{ route: "/first", handler: "/src/routes/first.ts" }] }] },
      },
    } as any);
    const chunkNames = createChunkNames(n);
    const config = {
      output: [
        { chunkFileNames: () => "placeholder.mjs" },
        { chunkFileNames: chunkNames.getChunkName },
      ],
    };

    expect(chunkNames.getChunkName(createChunk("route", ["/src/routes/first.ts"]))).toBe(
      "_routes/first.mjs"
    );
    n.routing.routes.routes.push({
      data: [{ route: "/second", handler: "/src/routes/second.ts" }],
    } as any);
    invalidateChunkNameCache(config);
    expect(chunkNames.getChunkName(createChunk("route", ["/src/routes/second.ts"]))).toBe(
      "_routes/second.mjs"
    );
    expect(() =>
      invalidateChunkNameCache({ output: { chunkFileNames: () => "unchanged.mjs" } })
    ).not.toThrow();
  });

  it("invalidates cached handlers at each build start", () => {
    const n = createNitro({
      options: {
        buildDir: "/build",
        tasks: { first: { handler: "/src/tasks/first.ts" } },
      },
      routing: {
        routes: {
          routes: [
            { data: [{ route: "/first", handler: "/src/routes/first.ts" }] },
            { data: [{ route: "/duplicate", handler: "/src/routes/shared.ts" }] },
          ],
        },
      },
    } as any);
    const chunkNames = createChunkNames(n);

    expect(chunkNames.getChunkName(createChunk("route", ["/src/routes/first.ts"]))).toBe(
      "_routes/first.mjs"
    );
    expect(chunkNames.getChunkName(createChunk("task", ["/src/tasks/first.ts"]))).toBe(
      "_tasks/[name].mjs"
    );

    n.routing.routes.routes.push({
      data: [{ route: "/second", handler: "/src/routes/second.ts" }],
    } as any);
    Object.assign(n.options.tasks, { second: { handler: "/src/tasks/second.ts" } });
    chunkNames.buildStart();
    expect(chunkNames.getChunkName(createChunk("route", ["/src/routes/second.ts"]))).toBe(
      "_routes/second.mjs"
    );
    expect(chunkNames.getChunkName(createChunk("task", ["/src/tasks/second.ts"]))).toBe(
      "_tasks/[name].mjs"
    );

    n.routing.routes.routes.splice(0, n.routing.routes.routes.length, {
      data: [{ route: "/replacement", handler: "/src/routes/shared.ts" }],
    } as any);
    for (const task of Object.keys(n.options.tasks)) {
      delete n.options.tasks[task];
    }
    chunkNames.buildStart();
    expect(chunkNames.getChunkName(createChunk("route", ["/src/routes/shared.ts"]))).toBe(
      "_routes/replacement.mjs"
    );
    expect(chunkNames.getChunkName(createChunk("task", ["/src/tasks/first.ts"]))).toBe(
      "_chunks/[name].mjs"
    );
  });

  it("preserves first-match route handler semantics in the cache", () => {
    const n = createNitro({
      routing: {
        routes: {
          routes: [
            { data: [{ route: "/first", handler: "/src/routes/shared.ts" }] },
            { data: [{ route: "/second", handler: "/src/routes/shared.ts" }] },
          ],
        },
      },
    } as any);
    expect(createChunkNames(n).getChunkName(createChunk("route", ["/src/routes/shared.ts"]))).toBe(
      "_routes/first.mjs"
    );
  });
});
