import type { Plugin, UserConfig } from "vite";
import type { Nitro } from "nitro/types";
import type { ViteDevToolsIntegration } from "./types.ts";
import { mergeConfig } from "../../config/_merge.ts";

/** Bridge opted-in Nitro module integrations to Vite's own DevTools plugin. */
export function nitroDevTools(getNitro: () => Nitro | Promise<Nitro>): Plugin {
  let integrations: Promise<ViteDevToolsIntegration[]> | undefined;

  const collect = () => {
    integrations ??= (async () => {
      const nitro = await getNitro();
      const collected: ViteDevToolsIntegration[] = [];
      if (nitro.options.dev) {
        await nitro.hooks.callHook("vite:devtools", collected);
      }
      return collected;
    })();
    return integrations;
  };

  return {
    name: "nitro:devtools",
    apply: (config, { command, isPreview }) =>
      command === "serve" && !isPreview && devToolsEnabled(config),
    async config(config) {
      if (
        (config as UserConfig & { pending?: boolean }).pending ||
        !devToolsEnabled(config) ||
        !(await hasDevToolsPlugin(config.plugins || []))
      ) {
        return;
      }
      const collected = await collect();
      return mergeConfig(...[...collected].reverse().map(contribution));
    },
    devtools: {
      async setup(context: unknown) {
        for (const integration of (await integrations) || []) {
          await integration.devtools?.setup(context);
        }
      },
    },
  } as Plugin & { devtools: { setup: (context: unknown) => Promise<void> } };
}

function devToolsEnabled(config: UserConfig): boolean {
  return config.devtools !== false && config.devtools?.enabled !== false;
}

async function hasDevToolsPlugin(plugins: NonNullable<UserConfig["plugins"]>): Promise<boolean> {
  const resolved = await Promise.all(plugins);
  for (const plugin of resolved) {
    if (Array.isArray(plugin)) {
      if (await hasDevToolsPlugin(plugin)) {
        return true;
      }
    } else if (plugin && plugin.name === "vite:devtools") {
      return true;
    }
  }
  return false;
}

function contribution(
  integration: ViteDevToolsIntegration
): Omit<UserConfig, "plugins" | "devtools"> {
  const {
    plugins: _plugins,
    devtools: _devtools,
    ...config
  } = (integration.config || {}) as UserConfig;
  return config;
}
