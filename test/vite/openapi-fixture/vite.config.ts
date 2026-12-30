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
        "POST /api/methods": { openAPIEnabled: false },
        "GET /api/example": { openAPIEnabled: false },
        "HEAD /api/check": { openAPIEnabled: true },
        "GET /api/check": { openAPIEnabled: false },
        "/api/café": { openAPIEnabled: false },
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
