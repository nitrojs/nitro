import { existsSync, promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import type { Context as FunctionContext } from "@netlify/functions";
import { execa, execaSync } from "execa";
import { join, resolve } from "pathe";
import { describe, expect, it, vi } from "vitest";
import type { Nitro } from "nitro/types";
import {
  generateNetlifyEdgeFunction,
  getStaticPaths,
  writeConfig,
} from "../../src/presets/netlify/utils.ts";
import { getPresetTmpDir, setupTest, testNitro } from "../tests.ts";
import { testBuiltinImports } from "./_builtin-imports.ts";

describe("nitro:preset:netlify", async () => {
  const ctx = await setupTest("netlify", {
    config: {
      output: {
        publicDir: resolve(getPresetTmpDir("netlify"), "dist"),
      },
      netlify: {
        config: {
          images: {
            remote_images: ["https://example.com/.*"],
          },
        },
      },
    },
  });
  testNitro(
    ctx,
    async () => {
      const { default: handler } = (await import(resolve(ctx.outDir, "server/main.mjs"))) as {
        default: (req: Request, _ctx: FunctionContext) => Promise<Response>;
      };
      return async ({ url: rawRelativeUrl, headers, method, body }) => {
        // creating new URL object to parse query easier
        const url = new URL(`https://example.com${rawRelativeUrl}`);
        const req = new Request(url, {
          headers: headers ?? {},
          method,
          body,
        });
        const res = await handler(req, {} as FunctionContext);
        return res;
      };
    },
    (_ctx, callHandler) => {
      it("adds route rules - redirects", async () => {
        const redirects = await fsp.readFile(resolve(ctx.outDir, "../dist/_redirects"), "utf8");

        expect(redirects).toMatchInlineSnapshot(`
          "/rules/nested/override	/other	302!
          /rules/nested/*	/base	302!
          /rules/redirect	/base	302!
          /rules/redirect/legacy/*	/:splat	302!
          /rules/redirect/wildcard-query/*	/target?param=:splat	301!
          /rules/redirect/wildcard/*	https://nitro.build/:splat	302!
          /rules/redirect/obj	https://nitro.build/	301!
          "
        `);
      });

      it("adds route rules - headers", async () => {
        const headers = await fsp.readFile(resolve(ctx.outDir, "../dist/_headers"), "utf8");

        expect(headers).toMatchInlineSnapshot(`
          "/build/*
            cache-control: public, max-age=3600, immutable
          /single-headers/*
            x-single: single
          /rules/matched/:id
            x-matched: param
          /rules/matched/*
            x-matched: wildcard
          /rules/nested/*
            x-test: test
          /rules/cors
            access-control-allow-methods: GET
          /rules/headers
            cache-control: s-maxage=60
          /*
            x-test: test
          "
        `);
      });

      it("writes config.json", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "../config.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(config).toMatchInlineSnapshot(`
          {
            "images": {
              "remote_images": [
                "https://example.com/.*",
              ],
            },
          }
        `);
      });

      // https://github.com/nitrojs/nitro/issues/5035
      // Public asset paths stay reachable by the function: with `preferStatic`,
      // existing assets are still served by the CDN, while missing ones reach
      // the function and get its `no-store` 404 instead of Netlify's own 404
      // page served with the `_headers` rules of the asset dir (immutable).
      it("writes server/server.mjs without excluding public asset paths", async () => {
        const serverFunctionFile = await fsp.readFile(
          resolve(ctx.outDir, "server/server.mjs"),
          "utf8"
        );
        expect(serverFunctionFile).toMatchInlineSnapshot(`
          "export { default } from "./main.mjs";
          export const config = {
            name: "server handler",
            generator: "nitro@3.x",
            path: "/*",
            nodeBundler: "none",
            includedFiles: ["**"],
            excludedPath: ["/.netlify/*"],
            preferStatic: true,
          };"
        `);
      });

      describe("matching ISR route rule with no max-age", () => {
        it("sets Netlify-CDN-Cache-Control header with revalidation after 1 year and durable directive", async () => {
          const { headers } = await callHandler({ url: "/rules/isr" });
          expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).toBe(
            "public, max-age=31536000, must-revalidate, durable"
          );
        });

        it("sets Cache-Control header with immediate revalidation", async () => {
          const { headers } = await callHandler({ url: "/rules/isr" });
          expect((headers as Record<string, string>)["cache-control"]).toBe(
            "public, max-age=0, must-revalidate"
          );
        });
      });

      it("does not overwrite a Netlify-CDN-Cache-Control header set by the handler", async () => {
        const { headers } = await callHandler({ url: "/rules/isr/cdn-cache-control" });
        expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).toBe("no-store");
        expect((headers as Record<string, string>)["cache-control"]).toBe(
          "public, max-age=0, must-revalidate"
        );
      });

      describe("matching ISR route rule with a max-age", () => {
        it("sets Netlify-CDN-Cache-Control header with SWC=1yr, given max-age, and durable directive", async () => {
          const { headers } = await callHandler({ url: "/rules/isr-ttl" });
          expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).toBe(
            "public, max-age=60, stale-while-revalidate=31536000, durable"
          );
        });

        it("sets Cache-Control header with immediate revalidation", async () => {
          const { headers } = await callHandler({ url: "/rules/isr-ttl" });
          expect((headers as Record<string, string>)["cache-control"]).toBe(
            "public, max-age=0, must-revalidate"
          );
        });
      });

      it("does not overwrite Cache-Control headers given a matching non-ISR route rule", async () => {
        const { headers } = await callHandler({ url: "/rules/dynamic" });
        expect((headers as Record<string, string>)["cache-control"]).not.toBeDefined();
        expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).not.toBeDefined();
      });

      // Regression test for https://github.com/nitrojs/nitro/issues/2431
      it("matches paths with a query string", async () => {
        const { headers } = await callHandler({
          url: "/rules/isr-ttl?foo=bar",
        });
        expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).toBe(
          "public, max-age=60, stale-while-revalidate=31536000, durable"
        );
      });

      it("forwards event.waitUntil to the Netlify context", async () => {
        const { default: handler } = (await import(resolve(ctx.outDir, "server/main.mjs"))) as {
          default: (req: Request, ctx: FunctionContext) => Promise<Response>;
        };
        const waitUntil = vi.fn();
        const res = await handler(new Request("https://example.com/wait-until"), {
          waitUntil,
        } as unknown as FunctionContext);
        expect(await res.text()).toBe("done");
        expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise));
      });

      // https://github.com/nitrojs/nitro/issues/5035
      // Missing public assets now reach the function, which opts them out of
      // the immutable `cache-control` route rule of the asset dir.
      it("returns a `no-store` 404 for a missing public asset", async () => {
        const { status, headers } = await callHandler({ url: "/build/does-not-exist.js" });
        expect(status).toBe(404);
        expect((headers as Record<string, string>)["cache-control"]).toBe("no-store");
      });
    }
  );

  describe("getStaticPaths", () => {
    it("always returns `/.netlify/*`", () => {
      expect(getStaticPaths([], "/base")).toEqual(["/.netlify/*"]);
    });

    it("returns a pattern with a leading slash for each non-fallthrough non-root public asset path", () => {
      const publicAssets = [
        {
          fallthrough: true,
          baseURL: "with-fallthrough",
          dir: "with-fallthrough-dir",
          maxAge: 0,
        },
        {
          fallthrough: true,
          dir: "with-fallthrough-no-baseURL-dir",
          maxAge: 0,
        },
        {
          fallthrough: false,
          dir: "no-fallthrough-no-baseURL-dir",
          maxAge: 0,
        },
        {
          fallthrough: false,
          dir: "no-fallthrough-root-baseURL-dir",
          baseURL: "/",
          maxAge: 0,
        },
        {
          baseURL: "with-default-fallthrough",
          dir: "with-default-fallthrough-dir",
          maxAge: 0,
        },
        {
          fallthrough: false,
          baseURL: "nested/no-fallthrough",
          dir: "nested/no-fallthrough-dir",
          maxAge: 0,
        },
      ];
      expect(getStaticPaths(publicAssets, "/base")).toEqual([
        "/.netlify/*",
        "/base/with-default-fallthrough/*",
        "/base/nested/no-fallthrough/*",
      ]);
    });
  });

  describe("generateNetlifyEdgeFunction", () => {
    it("inlines the edge function config with static paths excluded", () => {
      const nitro = {
        options: {
          baseURL: "/",
          framework: { name: "nitro", version: "3.x" },
          publicAssets: [{ baseURL: "build", dir: "build-dir", maxAge: 0 }],
        },
      } as unknown as Nitro;
      expect(generateNetlifyEdgeFunction(nitro)).toMatchInlineSnapshot(`
        "export { default } from "./main.mjs";
        export const config = {
          name: "edge server handler",
          generator: "nitro@3.x",
          path: "/*",
          excludedPath: ["/.netlify/*","/build/*"],
        };"
      `);
    });
  });

  describe("writeConfig", () => {
    it("removes stale config.json when config is empty", async () => {
      const dir = await fsp.mkdtemp(join(tmpdir(), "nitro-netlify-config-"));
      const configPath = join(dir, "config.json");
      await fsp.writeFile(configPath, JSON.stringify({ redirects: [] }));
      await writeConfig({ options: { netlify: {} } } as unknown as Nitro, configPath);
      expect(existsSync(configPath)).toBe(false);
      await fsp.rm(dir, { recursive: true, force: true });
    });
  });
});

describe("nitro:preset:netlify-edge", async () => {
  const ctx = await setupTest("netlify-edge", {
    config: {
      minify: false,
      output: {
        serverDir: resolve(getPresetTmpDir("netlify-edge"), ".output/server"),
        publicDir: resolve(getPresetTmpDir("netlify-edge"), "dist"),
      },
    },
  });

  testBuiltinImports(ctx);

  // Netlify Edge Functions run on Deno, which has no global `require`
  const hasDeno =
    execaSync("deno", ["--version"], { stdio: "ignore", reject: false }).exitCode === 0;
  it.runIf(hasDeno)("requires builtins from bundled CommonJS on Deno", async () => {
    const { stdout } = await execa(
      "deno",
      [
        "eval",
        `const { default: handler } = await import("./server.mjs");
        const res = await handler(new Request("http://localhost/cjs-builtins"), {});
        console.log(await res.text());`,
      ],
      { cwd: ctx.nitro!.options.output.serverDir }
    );
    expect(stdout).toBe("ok");
  });

  it.runIf(hasDeno)("forwards event.waitUntil to the Netlify context", async () => {
    const { stdout } = await execa(
      "deno",
      [
        "eval",
        `const { default: handler } = await import("./server.mjs");
        let calls = 0;
        const res = await handler(new Request("http://localhost/wait-until"), { waitUntil: () => calls++ });
        console.log(await res.text(), calls);`,
      ],
      { cwd: ctx.nitro!.options.output.serverDir }
    );
    expect(stdout).toBe("done 1");
  });
});
