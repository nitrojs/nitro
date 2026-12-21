import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  environments: { ssr: { resolve: { noExternal: ["@fixture/wasm-dep"] } } },
  plugins: [
    nitro({ preset: "standard", serverDir: "./", services: { ssr: { entry: "./service.ts" } } }),
  ],
});
