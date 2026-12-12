import { defineHandler } from "nitro";
import type { KVNamespace } from "@cloudflare/workers-types";

export default defineHandler(async (event) => {
  const { env } = event.req.runtime!.cloudflare!;
  const kv = env.TEST_KV as KVNamespace;
  await kv.put("binding-test", "works");
  return {
    userAgent: globalThis.navigator?.userAgent,
    value: await kv.get("binding-test"),
    mode: env.TEST_MODE,
  };
});
