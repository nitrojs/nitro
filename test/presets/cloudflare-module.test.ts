import { promises as fsp } from "node:fs";
import { Miniflare } from "miniflare";
import { resolve } from "pathe";
import { isWindows } from "std-env";
import { joinURL } from "ufo";
import { describe, expect, it } from "vitest";
import type { NitroConfig } from "nitro/types";

import { setupTest, testNitro } from "../tests.ts";
import { testBuiltinImports } from "./_builtin-imports.ts";

const presetFixturesDir = resolve(import.meta.dirname, "fixtures");

// TODO: rspack on Windows (https://github.com/nitrojs/nitro/issues/4948)
const skip = isWindows && process.env.NITRO_BUILDER === "rspack";

describe.skipIf(skip)("nitro:preset:cloudflare-module", async () => {
  const ctx = await setupTest("cloudflare-module", {
    config: {
      features: { websocket: true },
      handlers: [
        { route: "/_ws", handler: resolve(presetFixturesDir, "websocket-pubsub.ts") },
        {
          route: "/_import-meta-url",
          handler: resolve(presetFixturesDir, "import-meta-url.ts"),
        },
      ],
    },
  });

  testNitro(
    ctx,
    () => {
      const mf = new Miniflare({
        modules: true,
        compatibilityDate: "2025-04-01",
        scriptPath: resolve(ctx.outDir, "server/index.mjs"),
        modulesRules: [{ type: "CompiledWasm", include: ["**/*.wasm"] }],
        assets: {
          directory: resolve(ctx.outDir, "public"),
          routerConfig: { has_user_worker: true },
          assetConfig: {
            // https://developers.cloudflare.com/workers/static-assets/routing/#routing-configuration
            html_handling: "auto-trailing-slash" /* default */,
            not_found_handling: "none" /* default */,
          },
        },
        compatibilityFlags: ["nodejs_compat", "no_nodejs_compat_v2"],
        bindings: { ...ctx.env },
      });

      return async ({ url, headers, method, body }) => {
        const res = await mf.dispatchFetch("http://localhost" + url, {
          headers: headers || {},
          method: method || "GET",
          redirect: "manual",
          body,
        });

        return res as unknown as Response;
      };
    },
    (_ctx, callHandler) => {
      it("serves embedded string/template data without rewriting it", async () => {
        const { data, status } = await callHandler({ url: "/embedded-kit" });
        expect(status).toBe(200);
        expect(data.keys).toEqual(["h3.mjs"]);
        // Embedded module text is data: it must come back byte for byte, in both
        // string and template form (https://github.com/nitrojs/nitro/issues/4526)
        expect(data.values[0]).toBe(
          "const _require = createRequire(import.meta.url);\nexport default _require;"
        );
        expect(data.source).toContain('import "node:fs";');
        expect(data.source).toContain("const _require = createRequire(import.meta.url);");
        expect(data.source).toContain("nitro4526marker");
        expect(data.escaped).toBe("<\\/script> quoted");
        // The real call site in the same chunk is guarded, so `createRequire` did
        // not throw on `import.meta.url` being undefined
        // (https://github.com/nitrojs/nitro/issues/4132)
        expect(data.require).toBe("function");
      });

      it("guards module-level `new URL(x, import.meta.url)` on Workers", async () => {
        const { data, status } = await callHandler({ url: "/_import-meta-url" });
        expect(status).toBe(200);
        expect(data.staticUrl).toMatch(/^file:\/\/\/.*test.*\.txt$/);
        expect(data.dynamicUrl).toBe("file:///font.woff2");
      });
    }
  );

  it("does not let the browser cache a missing public asset", async () => {
    const mf = new Miniflare({
      modules: true,
      compatibilityDate: "2025-04-01",
      scriptPath: resolve(ctx.outDir, "server/index.mjs"),
      modulesRules: [{ type: "CompiledWasm", include: ["**/*.wasm"] }],
      assets: {
        directory: resolve(ctx.outDir, "public"),
        binding: "ASSETS",
        routerConfig: { has_user_worker: true },
        assetConfig: { html_handling: "auto-trailing-slash", not_found_handling: "none" },
      },
      compatibilityFlags: ["nodejs_compat", "no_nodejs_compat_v2"],
      bindings: { ...ctx.env },
    });
    try {
      const found = await mf.dispatchFetch("http://localhost/build/test.txt");
      expect(found.status).toBe(200);
      expect(found.headers.get("cache-control")).toMatch(/max-age=3600/);

      const missing = await mf.dispatchFetch("http://localhost/build/missing.js");
      expect(missing.status).toBe(404);
      expect(missing.headers.get("cache-control")).toBe("no-store");
    } finally {
      await mf.dispose();
    }
  });

  testBuiltinImports(ctx);

  it("should export the correct functions", async () => {
    const entry = await fsp.readFile(resolve(ctx.outDir, "server", "index.mjs"), "utf8");
    expect(entry).toMatch(/export \{[^}]*myScheduled[^}]*\}/);
    expect(entry).toMatch(/export \{[^}]*\$DurableObject[^}]*\}/);
  });

  it("serves the app from the `$DurableObject` class when its binding is declared", async () => {
    const mf = new Miniflare({
      modules: true,
      compatibilityDate: "2025-04-01",
      scriptPath: resolve(ctx.outDir, "server/index.mjs"),
      modulesRules: [{ type: "CompiledWasm", include: ["**/*.wasm"] }],
      compatibilityFlags: ["nodejs_compat", "no_nodejs_compat_v2"],
      durableObjects: { $DurableObject: "$DurableObject" },
      bindings: { ...ctx.env },
    });
    try {
      const namespace = await mf.getDurableObjectNamespace("$DurableObject");
      const stub = namespace.get(namespace.idFromName("server"));
      const res = await stub.fetch("http://localhost/api/hello");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ message: "Hello API" });
    } finally {
      await mf.dispose();
    }
  });

  it.each([
    { binding: true, received: ["ready", "pub:hi"] },
    { binding: false, received: ["ready"] },
  ])(
    "publishes WebSocket messages to peers only through the Durable Object (binding: $binding)",
    async ({ binding, received }) => {
      const mf = new Miniflare({
        modules: true,
        compatibilityDate: "2025-04-01",
        scriptPath: resolve(ctx.outDir, "server/index.mjs"),
        modulesRules: [{ type: "CompiledWasm", include: ["**/*.wasm"] }],
        compatibilityFlags: ["nodejs_compat", "no_nodejs_compat_v2"],
        durableObjects: binding ? { $DurableObject: "$DurableObject" } : undefined,
        bindings: { ...ctx.env },
      });
      try {
        const url = new URL("/_ws", await mf.ready);
        url.protocol = "ws:";
        const a = await connectWebSocket(url);
        const b = await connectWebSocket(url);
        a.ws.send("hi");
        await a.next("sent");
        if (binding) {
          await b.next("pub:hi");
        } else {
          await expect(b.next("pub:hi", 500)).rejects.toThrow('Timed out waiting for "pub:hi"');
        }
        a.ws.send("instance");
        await a.next(binding ? "instance:server" : "instance:undefined");
        expect(b.messages).toEqual(received);
        a.ws.close();
        b.ws.close();
      } finally {
        await mf.dispose();
      }
    }
  );

  it("should auto-generate cron triggers in wrangler.json", async () => {
    const wranglerConfig = await fsp
      .readFile(resolve(ctx.outDir, "server", "wrangler.json"), "utf8")
      .then((r) => JSON.parse(r));
    expect(wranglerConfig.triggers).toEqual({
      crons: ["* * * * *"],
    });
  });

  it("does not rewrite createRequire or strip node imports inside string/template data", async () => {
    const serverDir = resolve(ctx.outDir, "server");
    const files = await fsp.readdir(serverDir, { recursive: true });
    const code = (
      await Promise.all(
        files
          .filter((f) => typeof f === "string" && f.endsWith(".mjs"))
          .map((f) => fsp.readFile(resolve(serverDir, f), "utf8"))
      )
    ).join("\n");
    // Embedded data is preserved...
    expect(code).toContain("const _require = createRequire(import.meta.url);");
    expect(code).toContain('import "node:fs";');
    expect(code).toContain("nitro4526marker");
    // ...while real call sites in the same chunks are still rewritten
    // (Rspack calls namespace imports as `(0, ns.createRequire)(...)`)
    expect(code).toMatch(/createRequire\)?\(import\.meta\.url \|\| "file:\/\/\/"\)/);
  });

  describe("_headers", async () => {
    describe.for([["/"], ["/base/"]])("baseURL (%s)", async ([baseURL]) => {
      const ctx = await setupTest("cloudflare-module", {
        outDirSuffix: "-cf-headers-baseurl" + baseURL.replace("/", "-"),
        config: {
          baseURL: baseURL,
        },
      });

      it("generated _headers file", async () => {
        const config = await fsp.readFile(resolve(ctx.outDir + "/public", "_headers"), "utf8");
        expect(config).toBe(`${baseURL}*
  x-test: test
${baseURL}rules/headers
  cache-control: s-maxage=60
${baseURL}rules/cors
  access-control-allow-methods: GET
${baseURL}rules/matched/*
  x-matched: wildcard
${baseURL}rules/matched/:id
  ! x-matched
  x-matched: param
${baseURL}single-headers/*
  x-single: single
${baseURL}build/*
  cache-control: public, max-age=3600, immutable`);
      });

      it("resolved header values", async () => {
        const mf = new Miniflare({
          modules: true,
          compatibilityDate: "2025-04-01",
          scriptPath: resolve(ctx.outDir, "server/index.mjs"),
          modulesRules: [{ type: "CompiledWasm", include: ["**/*.wasm"] }],
          compatibilityFlags: ["nodejs_compat", "no_nodejs_compat_v2"],
          bindings: { ...ctx.env },
          assets: {
            directory: resolve(ctx.outDir, "public"),
            binding: "ASSETS",
            routerConfig: { has_user_worker: true },
            assetConfig: { html_handling: "auto-trailing-slash", not_found_handling: "none" },
          },
        });

        try {
          const found = await mf.dispatchFetch("http://localhost" + baseURL + "build/test.txt");
          expect(found.status).toBe(200);
          expect(found.headers.get("x-test")).toBe("test");
          expect(found.headers.get("cache-control")).toBe("public, max-age=3600, immutable");
        } finally {
          await mf.dispose();
        }
      });
    });

    const routeTests: Array<
      [string, NitroConfig["routeRules"], string, [string, Record<string, string | null>][]]
    > = [
      [
        "basic-depth",
        {
          "/_header/**": {
            headers: {
              "x-cf-test": "0",
              "x-cf-inherit": "0", // Only output once in file, but should appear on all resolved values.
              "x-cf-splat": ":splat",
            },
          },
          "/_header/0": {
            headers: {
              "x-cf-test": "0", // Omitted because it matches parent
            },
          },
          "/_header/1/**": {
            headers: {
              "x-cf-test": "1", // Wildcard path overrides parent
            },
          },
          "/_header/1/2/**": {
            headers: {
              "x-cf-test": "2", // Intermediary value for testing nested value
            },
          },
          "/_header/1/2/1": {
            headers: {
              "x-cf-test": "1", // Matches up two levels, but needs override from immediate parent
            },
          },
          "/_header/1/2/2": {
            headers: {
              "x-cf-test": "2", // Matches parent, should be omitted
            },
          },
          "/_header/2/2/0": {
            headers: {
              "x-cf-test": "0", // Matches top level with no intermediary - should be omitted.
            },
          },
        },
        `/_header/*
  x-cf-test: 0
  x-cf-inherit: 0
  x-cf-splat: :splat
/_header/1/*
  ! x-cf-test
  x-cf-test: 1
/_header/1/2/*
  ! x-cf-test
  x-cf-test: 2
/_header/1/2/1
  ! x-cf-test
  x-cf-test: 1`,
        [
          [
            "_header/vlskqb",
            {
              "x-cf-test": "0",
              "x-cf-inherit": "0",
            },
          ],
          [
            "_header/1/jvebrm",
            {
              "x-cf-test": "1",
              "x-cf-inherit": "0",
            },
          ],
          [
            "_header/1/2/nvgkos",
            {
              "x-cf-test": "2",
              "x-cf-inherit": "0",
            },
          ],
          [
            "_header/1/2/1",
            {
              "x-cf-test": "1",
              "x-cf-inherit": "0",
            },
          ],
        ],
      ],
      [
        "case-insensitivity",
        {
          "/_header/**": {
            headers: {
              "x-cf-test": "0",
            },
          },
          "/_header/a": {
            headers: {
              "x-cf-test": "a", // Static path overrides parent
            },
          },
          "/_header/B": {
            headers: {
              "X-CF-Test": "0", // Omitted because of case-insensitive match to parent
            },
          },
        },
        `/_header/*
  x-cf-test: 0
/_header/a
  ! x-cf-test
  x-cf-test: a`,
        [
          ["_header/a", { "x-cf-test": "a" }],
          ["_header/b", { "x-cf-test": "0" }],
        ],
      ],
      [
        // Values containing parameters should be defined on all relevant depths, since they are not inherited.
        "parameter-replacement",
        {
          "/_header/:param": {
            headers: {
              "x-cf-param-static": "1",
              "x-cf-param-dynamic": ":param",
            },
          },
          "/_header/:param/a": {
            headers: {
              "x-cf-param-static": "2",
              "x-cf-param-dynamic": ":param",
            },
          },
        },
        `/_header/:param/a
  x-cf-param-static: 2
  x-cf-param-dynamic: :param
/_header/:param
  x-cf-param-static: 1
  x-cf-param-dynamic: :param`,
        [
          [
            "_header/dfshim",
            {
              "x-cf-param-static": "1",
              "x-cf-param-dynamic": "dfshim",
            },
          ],
          [
            "_header/youukx/a",
            {
              "x-cf-param-static": "2",
              "x-cf-param-dynamic": "youukx",
            },
          ],
          [
            "_header/jxkhby/b",
            {
              // Values on parameterized paths aren't inherited.
              "x-cf-param-static": null,
              "x-cf-param-dynamic": null,
            },
          ],
        ],
      ],
      [
        // Values containing :splat are inherited, so must be redefined at a new depth to resolve to the correct value.
        "splat-replacement",
        {
          "/_header/**": {
            headers: {
              "x-cf-splat": ":splat",
            },
          },
          "/_header/with-splat-value/**": {
            headers: {
              // Matches inherited value, but needs to be detached first so splat resolves to correct portion of path.
              "x-cf-splat": ":splat",
            },
          },
          "/_header/with-splat-value/with-param/:param/**": {
            headers: {
              "x-cf-splat": ":splat",
              "x-cf-param": ":param",
            },
          },
          // Same parameter name but at a new depth.
          "/_header/with-splat-value/with-param/same-param/:param/**": {
            headers: {
              "x-cf-splat": ":splat",
              "x-cf-param": ":param",
            },
          },
        },
        `/_header/*
  x-cf-splat: :splat
/_header/with-splat-value/*
  ! x-cf-splat
  x-cf-splat: :splat
/_header/with-splat-value/with-param/:param/*
  ! x-cf-splat
  x-cf-splat: :splat
  x-cf-param: :param
/_header/with-splat-value/with-param/same-param/:param/*
  ! x-cf-splat
  x-cf-splat: :splat
  ! x-cf-param
  x-cf-param: :param`,
        [
          [
            "_header/with-splat-value/jyvxxl",
            {
              "x-cf-splat": "jyvxxl",
            },
          ],
          [
            "_header/with-splat-value/with-param/ctpwgf/zaljqf",
            {
              "x-cf-splat": "zaljqf",
              "x-cf-param": "ctpwgf",
            },
          ],
          [
            "_header/with-splat-value/with-param/same-param/bikdub/vxpozh",
            {
              "x-cf-splat": "vxpozh",
              "x-cf-param": "bikdub",
            },
          ],
          [
            "_header/without-splat-value/oqxfdn",
            {
              "x-cf-splat": "without-splat-value/oqxfdn",
            },
          ],
        ],
      ],
      [
        // A parameter at the same depth as a splat, with static header values.
        "splat-param",
        {
          "/_header/splat-param-equal/**": {
            headers: {
              "x-cf-param-equal": "1", // Must be kept, as the param rule does not match deeper paths.
            },
          },
          "/_header/splat-param-equal/:param": {
            headers: {
              "x-cf-param-equal": "1", // Omitted because it matches parent
            },
          },
          "/_header/splat-param-differ/**": {
            headers: {
              "x-cf-param-differ": "0",
            },
          },
          "/_header/splat-param-differ/:param": {
            headers: {
              "x-cf-param-differ": "1", // Param path overrides parent
            },
          },
        },
        `/_header/splat-param-equal/*
  x-cf-param-equal: 1
/_header/splat-param-differ/*
  x-cf-param-differ: 0
/_header/splat-param-differ/:param
  ! x-cf-param-differ
  x-cf-param-differ: 1`,
        [
          ["_header/splat-param-equal/fjwqza", { "x-cf-param-equal": "1" }],
          ["_header/splat-param-equal/vbnrty/xuqelm", { "x-cf-param-equal": "1" }],
          ["_header/splat-param-differ/hgtrea", { "x-cf-param-differ": "1" }],
          ["_header/splat-param-differ/plokmj/wsxedc", { "x-cf-param-differ": "0" }],
        ],
      ],
      [
        // Overlaping rules with splat and parameter at different depths
        "splat-param-overlap",
        {
          "/_header/**": {
            headers: {
              "x-cf-test": "0",
              "x-cf-splat": ":splat",
            },
          },
          "/_header/splat-param-overlap/**": {
            headers: {
              "x-cf-test": "0",
            },
          },
          "/_header/splat-param-overlap/:param/**": {
            headers: {
              "x-cf-test": "1",
            },
          },
          "/_header/splat-param-overlap/cjhvmp/**": {
            headers: {
              "x-cf-test": "0", // Needs to be detached from param value so can reset to match splat.
            },
          },
          "/_header/splat-param-overlap/zbqpol": {
            headers: {
              "x-cf-test": "1",
            },
          },
        },
        `/_header/*
  x-cf-test: 0
  x-cf-splat: :splat
/_header/splat-param-overlap/:param/*
  ! x-cf-test
  x-cf-test: 1
/_header/splat-param-overlap/cjhvmp/*
  ! x-cf-test
  x-cf-test: 0
/_header/splat-param-overlap/zbqpol
  ! x-cf-test
  x-cf-test: 1`,
        [
          [
            "_header/splat-param-overlap/oaugnq", // Matches _header/splat-param-overlap/**
            {
              "x-cf-test": "0",
            },
          ],
          [
            "_header/splat-param-overlap/brsvhe/ngjmkh", // Matches _header/splat-param-overlap/:param/**
            {
              "x-cf-test": "1",
            },
          ],
          [
            "_header/splat-param-overlap/cjhvmp/skxghp", // Matches _header/splat-param-overlap/cjhvmp/**
            {
              "x-cf-test": "0",
            },
          ],
          [
            "_header/splat-param-overlap/zbqpol",
            {
              "x-cf-test": "1",
            },
          ],
        ],
      ],
      [
        // Rules that may conflict between sorted order and path depth
        "depth-conflicts",
        {
          "/_header/**": {
            headers: {
              "x-cf-test": "vloalc",
              "x-cf-hxvjdr": "1",
            },
          },
          "/_header/:a/bar/**": {
            headers: {
              "x-cf-test": "ijqoma",
              "x-cf-ctrlyc": "1",
            },
          },
          "/_header/:z/**": {
            headers: {
              "x-cf-test": "vloalc",
              "x-cf-ydadeo": "1",
            },
          },
          "/_header/foo/bar/baz": {
            headers: {
              "x-cf-test": "vloalc",
              "x-cf-ztjltt": "1",
            },
          },
        },
        `/_header/*
  x-cf-test: vloalc
  x-cf-hxvjdr: 1
/_header/:z/*
  x-cf-ydadeo: 1
/_header/:a/bar/*
  ! x-cf-test
  x-cf-test: ijqoma
  x-cf-ctrlyc: 1
/_header/foo/bar/baz
  ! x-cf-test
  x-cf-test: vloalc
  x-cf-ztjltt: 1`,
        [
          [
            "_header/nedevj", // Matches _header/**
            {
              "x-cf-test": "vloalc",
              "x-cf-hxvjdr": "1",
            },
          ],
          [
            "_header/gxgkla/cpzsil", // Matches _header/:z/**
            {
              "x-cf-test": "vloalc",
              "x-cf-hxvjdr": "1",
              "x-cf-ydadeo": "1",
            },
          ],
          [
            "_header/fkjoce/bar/nmylcx", // Matches _header/:a/bar/** and _header/:z/**
            {
              "x-cf-test": "ijqoma",
              "x-cf-hxvjdr": "1",
              "x-cf-ydadeo": "1",
              "x-cf-ctrlyc": "1",
            },
          ],
          [
            "_header/foo/bar/baz",
            {
              "x-cf-test": "vloalc",
              "x-cf-hxvjdr": "1",
              "x-cf-ctrlyc": "1",
              "x-cf-ydadeo": "1",
              "x-cf-ztjltt": "1",
            },
          ],
        ],
      ],
      [
        "internal-splat",
        {
          "/_header/**": {
            headers: {
              "x-cf-test": "0",
              "x-cf-splat": ":splat",
            },
          },
          "/_header/*.png": {
            headers: {
              "x-cf-test": "ubizrf",
              "x-cf-png-splat": ":splat",
            },
          },
        },
        `/_header/*
  x-cf-test: 0
  x-cf-splat: :splat
/_header/*.png
  ! x-cf-test
  x-cf-test: ubizrf
  x-cf-png-splat: :splat`,
        [
          [
            "_header/test.png",
            {
              "x-cf-test": "ubizrf",
              "x-cf-splat": "test.png",
              "x-cf-png-splat": "test",
            },
          ],
          [
            "_header/depth/test.png",
            {
              "x-cf-test": "ubizrf",
              "x-cf-splat": "depth/test.png",
              "x-cf-png-splat": "depth/test",
            },
          ],
        ],
      ],
      [
        "extra-slashes",
        {
          "//leading-slash": {
            headers: {
              "x-leading-slash": "1",
            },
          },
          "/trailing-slash/": {
            headers: {
              "x-trailing-slash": "1",
            },
          },
          "/empty//segment": {
            headers: {
              "x-empty-segment": "1",
            },
          },
          "/undefined": {},
          "/empty": {
            headers: {},
          },
          // Unsupported, will be skipped in output.
          "/middle/**/splat": {
            headers: {
              "x-cf-middle-splat": "1",
            },
          },
        },
        `//leading-slash
  x-leading-slash: 1
/trailing-slash/
  x-trailing-slash: 1
/empty//segment
  x-empty-segment: 1`,
        [
          // Leading slash and empty middle segment can't be requested.
          [
            "/trailing-slash/",
            {
              "x-trailing-slash": "1",
            },
          ],
        ],
      ],
    ];

    describe.for(routeTests)(
      "rules (%s)",
      async ([name, routeRules, expectedFileContents, expectedHeaders]) => {
        const ctx = await setupTest("cloudflare-module", {
          outDirSuffix: "-cf-headers-rules-" + name,
          config: {
            routeRules,
          },
        });

        it("generated _headers file", async () => {
          const config = await fsp.readFile(resolve(ctx.outDir + "/public", "_headers"), "utf8");
          expect(config).toMatch(expectedFileContents);
        });

        it("resolved header values", async () => {
          for (const [path, _] of expectedHeaders) {
            await fsp.cp(
              resolve(ctx.outDir + "/public/build/test.txt"),
              resolve(
                ctx.outDir + "/public",
                joinURL(".", path, path.endsWith("/") ? "/index.html" : "")
              )
            );
          }

          const mf = new Miniflare({
            modules: true,
            compatibilityDate: "2025-04-01",
            scriptPath: resolve(ctx.outDir, "server/index.mjs"),
            modulesRules: [{ type: "CompiledWasm", include: ["**/*.wasm"] }],
            compatibilityFlags: ["nodejs_compat", "no_nodejs_compat_v2"],
            bindings: { ...ctx.env },
            assets: {
              directory: resolve(ctx.outDir, "public"),
              binding: "ASSETS",
              routerConfig: { has_user_worker: true },
              assetConfig: { html_handling: "auto-trailing-slash", not_found_handling: "none" },
            },
          });

          try {
            for (const [path, headers] of expectedHeaders) {
              const found = await mf.dispatchFetch("http://localhost/" + path);
              expect(found.status, path).toBe(200);

              for (const headerName in headers) {
                expect(found.headers.get(headerName), `${path}: ${headerName}`).toBe(
                  headers[headerName]
                );
              }
            }
          } finally {
            await mf.dispose();
          }
        });
      }
    );
  });
});

async function connectWebSocket(url: URL) {
  const ws = new WebSocket(url);
  const messages: string[] = [];
  const waiters = new Map<string, () => void>();
  ws.addEventListener("message", (event) => {
    const data = String(event.data);
    messages.push(data);
    waiters.get(data)?.();
  });
  const next = (message: string, timeoutMs = 5000) =>
    messages.includes(message)
      ? Promise.resolve()
      : new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error(`Timed out waiting for "${message}"`)),
            timeoutMs
          );
          waiters.set(message, () => {
            clearTimeout(timeout);
            resolve();
          });
        });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("WebSocket connection failed")));
  });
  await next("ready");
  return { ws, messages, next };
}
