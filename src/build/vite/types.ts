import type { TransformResult, Plugin as VitePlugin } from "vite";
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
  /** The Nitro instance, available once the Vite `config` hook of Nitro has run. */
  readonly nitro: Nitro | undefined;

  /**
   * Whether Nitro serves a request in dev with an explicit route: a Nitro route other than a root
   * catch-all (such as the SSR renderer), a dev handler, a dev proxy or a public asset dir without
   * fallthrough. `HEAD` falls back to `GET` routes. Vite paths (`/@vite/`, `/@fs/`, `/@id/`) and
   * URLs handled by a middleware mounted on a route of the Vite dev server never match. Always
   * `false` outside of the dev server.
   *
   * @param method Method to match, e.g. `access-control-request-method` of a preflight request.
   * @param url Request URL as received by the Vite dev server, including the Vite `base`.
   */
  hasRoute(method: string, url: string): boolean;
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
