import { Miniflare } from "miniflare";
import { resolve } from "pathe";
import { isWindows } from "std-env";
import { afterAll, describe, expect, it } from "vitest";

import { setupTest, testNitro } from "../tests.ts";

const presetFixturesDir = resolve(import.meta.dirname, "fixtures");

// TODO: rspack on Windows (https://github.com/nitrojs/nitro/issues/4948)
const skip = isWindows && process.env.NITRO_BUILDER === "rspack";

describe.skipIf(skip)("nitro:preset:zephyr", async () => {
  const ctx = await setupTest("zephyr", {
    config: {
      handlers: [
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
        compatibilityDate: "2026-04-12",
        modulesRoot: ctx.outDir,
        scriptPath: resolve(ctx.outDir, "server/index.mjs"),
        modulesRules: [{ type: "CompiledWasm", include: ["**/*.wasm"] }],
        assets: {
          directory: resolve(ctx.outDir, "client"),
          routerConfig: { has_user_worker: true },
        },
        compatibilityFlags: ["nodejs_compat"],
        bindings: { ...ctx.env },
      });
      afterAll(() => mf.dispose());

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
      it("guards module-level `new URL(x, import.meta.url)` on Workers", async () => {
        const { data, status } = await callHandler({ url: "/_import-meta-url" });
        expect(status).toBe(200);
        expect(data.dynamicUrl).toBe("file:///font.woff2");
      });
    }
  );
});
