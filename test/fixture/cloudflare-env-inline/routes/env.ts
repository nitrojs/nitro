import { defineHandler } from "nitro";

export default defineHandler((event) => {
  const env = event.req.runtime!.cloudflare!.env as Record<string, unknown>;
  return {
    fileEnv: env.FILE_ENV ?? null,
    fileTop: env.FILE_TOP ?? null,
    inlineEnv: env.INLINE_ENV ?? null,
    inlineTop: env.INLINE_TOP ?? null,
  };
});
