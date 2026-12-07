import type { Plugin as VitePlugin, ViteDevServer } from "vite";
import type { NitroPluginContext, NitroVitePluginAPI } from "./types.ts";
import { isViteRoute } from "./_middleware-route.ts";

/**
 * Exposes the Nitro plugin API to other Vite plugins:
 * `config.plugins.find((p) => p.name === "nitro")?.api`.
 */
export function nitroAPI(ctx: NitroPluginContext): VitePlugin {
  let devServer: ViteDevServer | undefined;
  const api: NitroVitePluginAPI = {
    get nitro() {
      return ctx.nitro;
    },
    hasRoute: (method, url) =>
      !!devServer &&
      !!ctx.devApp &&
      !isViteRoute(devServer, url) &&
      !!ctx.devApp.matchRoute(method, url).explicit,
  };
  return {
    name: "nitro",
    sharedDuringBuild: true,
    api,
    configureServer(server) {
      devServer = server;
    },
  };
}
