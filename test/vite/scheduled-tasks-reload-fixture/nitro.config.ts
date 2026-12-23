import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: "./",
  experimental: { tasks: true },
  scheduledTasks: { "* * * * * *": ["tick"] },
});
