import { appendFileSync } from "node:fs";
import { definePlugin } from "nitro";

const startupLog = process.env.NITRO_TEST_DEV_RELOAD_LOG;
if (startupLog) {
  appendFileSync(startupLog, "plugin:module\n");
}

export default definePlugin((nitroApp) => {
  if (startupLog) {
    appendFileSync(startupLog, "plugin:init\n");
  }
  nitroApp.hooks.hook("dev:reload", async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    const log = process.env.NITRO_TEST_DEV_RELOAD_LOG;
    if (log) {
      appendFileSync(log, "runtime:dev-reload\n");
    }
  });
});
