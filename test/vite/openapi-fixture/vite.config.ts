import { defineConfig } from "vite";
import { nitro } from "nitro/vite";

export default defineConfig({
  plugins: [
    nitro({
      serverDir: "./",
      experimental: { openAPI: true },
      routeRules: {
        "/api/admin/**": { openAPIEnabled: false },
        "/api/admin/health": { openAPIEnabled: true },
      },
      openAPI: {
        meta: {
          title: "OpenAPI Test API",
          description: "OpenAPI Test Description",
        },
      },
    }),
  ],
});
