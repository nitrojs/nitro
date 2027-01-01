import type { ConfigEnv, Plugin, UserConfig } from "vite";
import type { Nitro } from "nitro/types";
import type { ViteDevToolsIntegration } from "./types.ts";
import { klona } from "klona/full";
import { importVite, viteImportOptions } from "./_import.ts";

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
    async config(config, configEnv) {
      if (
        (config as UserConfig & { pending?: boolean }).pending ||
        !devToolsEnabled(config) ||
        !(await hasDevToolsPlugin(config.plugins || [], config, configEnv))
      ) {
        return;
      }
      const collected = await collect();
      if (collected.length === 0) {
        return;
      }
      const { mergeConfig } = await importVite(viteImportOptions(await getNitro()));
      let merged: UserConfig = {};
      for (const integration of collected) {
        merged = mergeConfig(merged, klona(contribution(integration)));
      }
      return merged;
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

async function hasDevToolsPlugin(
  plugins: NonNullable<UserConfig["plugins"]>,
  config: UserConfig,
  configEnv: ConfigEnv
): Promise<boolean> {
  const resolved = await Promise.all(plugins);
  for (const plugin of resolved) {
    if (Array.isArray(plugin)) {
      if (await hasDevToolsPlugin(plugin, config, configEnv)) {
        return true;
      }
    } else if (
      plugin &&
      plugin.name === "vite:devtools" &&
      pluginApplies(plugin, config, configEnv)
    ) {
      return true;
    }
  }
  return false;
}

function pluginApplies(plugin: Plugin, config: UserConfig, configEnv: ConfigEnv): boolean {
  if (!plugin.apply) {
    return true;
  }
  if (typeof plugin.apply === "function") {
    return Boolean(plugin.apply({ ...config, mode: configEnv.mode }, configEnv));
  }
  return plugin.apply === configEnv.command;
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
