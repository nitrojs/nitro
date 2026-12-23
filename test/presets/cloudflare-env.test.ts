import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, createDevServer, createNitro, prepare } from "nitro/builder";
import { isWindows } from "std-env";

const { createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

const skipNitroDev =
  process.env.NITRO_BUILDER === "vite" || (isWindows && process.env.NITRO_BUILDER === "rspack");

const cases = [
  {
    name: "selects the config file environment and hides top-level bindings from both configs",
    rootDir: fileURLToPath(new URL("../fixture/cloudflare-env-dev", import.meta.url)),
    expected: { fileEnv: "file-env", fileTop: null, inlineEnv: null, inlineTop: null },
  },
  {
    name: "selects the inline environment and hides top-level bindings from the config file",
    rootDir: fileURLToPath(new URL("../fixture/cloudflare-env-inline", import.meta.url)),
    expected: { fileEnv: null, fileTop: null, inlineEnv: "inline-env", inlineTop: null },
  },
];

for (const mode of ["nitro", "vite"] as const) {
  if (mode === "nitro" && skipNitroDev) continue;
  for (const testCase of cases) {
    describe(`cloudflare wranglerEnv (${mode}): ${testCase.name}`, { concurrent: false }, () => {
      let fetchEnv: () => Promise<Response>;
      let close: () => Promise<void>;

      beforeAll(async () => {
        if (mode === "nitro") {
          const nitro = await createNitro({
            rootDir: testCase.rootDir,
            dev: true,
            builder: (process.env.NITRO_BUILDER as "rollup" | "rolldown") || "rolldown",
          });
          close = () => nitro.close();
          const server = createDevServer(nitro);
          await prepare(nitro);
          const ready = new Promise<void>((resolve) =>
            nitro.hooks.hook("dev:reload", () => resolve())
          );
          await build(nitro);
          await ready;
          fetchEnv = async () =>
            server.fetch(
              Object.assign(new Request(new URL("/env", "http://localhost")), {
                ip: "127.0.0.1",
              })
            );
        } else {
          const server = await createServer({ root: testCase.rootDir, logLevel: "warn" });
          close = () => server.close();
          await server.listen(0);
          const url = new URL("/env", server.resolvedUrls!.local[0]);
          fetchEnv = () => fetch(url);
        }
      }, 60_000);

      afterAll(async () => {
        await close?.();
      });

      it("matches the selected Wrangler environment", async () => {
        const response = await fetchEnv();
        const body = await response.text();
        expect(response.status, body).toBe(200);
        expect(JSON.parse(body)).toEqual(testCase.expected);
      });
    });
  }
}
