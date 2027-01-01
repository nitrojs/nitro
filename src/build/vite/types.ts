import type { TransformResult, Plugin as VitePlugin, UserConfig } from "vite";
import type { getBundlerConfig } from "./bundler.ts";
import type { Nitro, NitroConfig, NitroModule, NitroServiceConfig } from "nitro/types";
import type { RunnerManager } from "env-runner";
import type { NitroDevApp } from "../../dev/app.ts";
import type { AssetsImportState } from "./_assets.ts";

export type { ViteServiceConfig } from "nitro/types";

declare module "vite" {
  interface UserConfig {
    /**
     * Nitro Vite Plugin options.
     */
    nitro?: NitroConfig;
  }

  interface Plugin {
    nitro?: NitroModule;
  }
}

/** Experimental Vite DevTools integration contributed by a Nitro module. */
export interface ViteDevToolsIntegration<Context = unknown> {
  /** Integration name. */
  name: string;
  /** Non-plugin Vite config. Root `plugins` and `devtools` options are ignored. */
  config?: Omit<UserConfig, "plugins" | "devtools">;
  /** Receives the context of the user's own `vite:devtools` plugin. */
  devtools?: {
    setup(context: Context): void | Promise<void>;
  };
}

export interface NitroPluginConfig extends NitroConfig {
  /**
   * Existing Nitro instance to use instead of creating one (for frameworks that create Nitro themselves).
   */
  _nitro?: Nitro;
}

/**
 * API of the `nitro` Vite plugin, for frameworks building on Nitro:
 * `config.plugins.find((p) => p.name === "nitro")?.api`.
 */
export interface NitroVitePluginAPI {
  /**
   * The Nitro instance, available once the Vite `config` hook of Nitro has run.
   *
   * In development, `nitro.routing.hasRoute(method, url)` also matches dev handlers, dev proxies
   * and public asset dirs without fallthrough, and never matches what the Vite dev server serves
   * itself (`/@vite/`, `/@fs/` and `/@id/` paths, middleware mounted on a route).
   */
  readonly nitro: Nitro | undefined;
}

export interface NitroPluginContext {
  nitro?: Nitro;
  pluginConfig: NitroPluginConfig;
  bundlerConfig?: Awaited<ReturnType<typeof getBundlerConfig>>;
  devApp?: NitroDevApp;
  services: Record<string, NitroServiceConfig>;

  _isRolldown?: boolean;
  _isVitest?: boolean;
  _initialized?: boolean;
  _viteVersionChecked?: boolean;
  _envRunner?: RunnerManager;
  _closingEnvRunner?: boolean;
  _closePromise?: Promise<void>;
  _initPromise?: Promise<RunnerManager>;
  _viteEnvs?: Map<string, string>;
  _transformRequest?: (id: string) => Promise<TransformResult | null | undefined>;
  _publicDistDir?: string;
  _entryPoints: Record<string, string>;
  _pluginModules?: VitePlugin[];
  _nitroEnvAliases?: string[];
  _assetsImport?: AssetsImportState;
}
