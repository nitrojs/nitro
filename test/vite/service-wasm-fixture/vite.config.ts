import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  environments: { ssr: { resolve: { noExternal: ["@fixture/wasm-dep"] } } },
  plugins: [
    nitro({
      serverDir: "./",
      services: { ssr: { entry: "./service.ts" } },
      output: { dir: process.env.TEST_OUTPUT_DIR || ".output" },
      wasm: process.env.TEST_DISABLE_WASM ? false : {},
    }),
  ],
});
