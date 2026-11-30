import type { PresetEnv } from "../../../build/env.ts";
import { join } from "pathe";
import { presetsDir } from "#nitro/meta";
import * as workerdNodeCompat from "./node-compat.ts";

// https://platform-node-compat.pi0.workers.dev/

export const unenvCfNodeCompat: PresetEnv = {
  builtinModules: workerdNodeCompat.builtnNodeModules,
  alias: {
    ...Object.fromEntries(
      workerdNodeCompat.builtnNodeModules.flatMap((m) => [
        [m, m],
        [m.replace("node:", ""), m],
      ])
    ),
  },
  inject: {
    global: "#nitro/runtime/polyfills/globalthis",
    process: "node:process",
    clearImmediate: ["node:timers", "clearImmediate"],
    setImmediate: ["node:timers", "setImmediate"],
    Buffer: ["node:buffer", "Buffer"],
    performance: false, // Native
  },
};

export const unenvCfExternals: PresetEnv = {
  builtinModules: [
    "cloudflare:email",
    "cloudflare:sockets",
    "cloudflare:workers",
    "cloudflare:workflows",
  ],
};

// Node.js stubs for `cloudflare:*` modules during prerendering so Worker-only
// exports (e.g. Durable Objects or Workflows re-exported from `server.ts`) can
// load without failing Node's ESM loader.
export const unenvCfPrerender: PresetEnv = {
  alias: {
    "cloudflare:email": join(presetsDir, "cloudflare/runtime/_prerender/email"),
    "cloudflare:sockets": join(presetsDir, "cloudflare/runtime/_prerender/sockets"),
    "cloudflare:workers": join(presetsDir, "cloudflare/runtime/_prerender/workers"),
    "cloudflare:workflows": join(presetsDir, "cloudflare/runtime/_prerender/workflows"),
  },
};
