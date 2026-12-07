import type { Plugin as VitePlugin } from "vite";
import type { NitroPluginContext, NitroVitePluginAPI } from "./types.ts";

/**
 * Exposes the Nitro plugin API to other Vite plugins:
 * `config.plugins.find((p) => p.name === "nitro")?.api`.
 */
export function nitroAPI(ctx: NitroPluginContext): VitePlugin {
  const api: NitroVitePluginAPI = {
    get nitro() {
      return ctx.nitro;
    },
  };
  return { name: "nitro", sharedDuringBuild: true, api };
}
