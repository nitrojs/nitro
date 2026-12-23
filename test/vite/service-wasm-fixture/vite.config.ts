import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

const disableWasm = !!process.env.TEST_DISABLE_WASM;

export default defineConfig({
  environments: { ssr: { resolve: { noExternal: ["@fixture/wasm-dep"] } } },
  plugins: [
    nitro({
      serverDir: "./",
      services: { ssr: { entry: disableWasm ? "./service.ts" : "./own-service.ts" } },
      ignore: disableWasm ? ["routes/own.ts"] : [],
      output: { dir: process.env.TEST_OUTPUT_DIR || ".output" },
      wasm: disableWasm ? false : {},
    }),
  ],
});
