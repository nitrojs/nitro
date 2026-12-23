import { defineConfig } from "nitro";

export default defineConfig({
  preset: "standard",
  prerender: { routes: ["/lazy"] },
});
