import { handleCallback, send } from "@vercel/queue";
import { defineHandler, HTTPError } from "nitro/h3";
import { useNitroApp, useNitroHooks } from "nitro/app";

export default defineHandler((event) => {
  if (!import.meta.dev && process.env.NITRO_VERCEL_TRIGGER_FUNCTION !== "1") {
    throw new HTTPError({ status: 404 });
  }
  return handleCallback(async (message, metadata) => {
    try {
      await useNitroHooks().callHook("vercel:queue", { message, metadata, send });
    } catch (error) {
      console.error("[vercel:queue]", error);
      useNitroApp().captureError?.(error as Error, { event, tags: ["vercel:queue"] });
      throw error;
    }
  })(event.req as Request);
});
