/**
 * Structural shape of a Vite DevTools integration contributed by a Nitro module.
 *
 * Vite is optional, so Nitro's public types must not import it. `config` accepts a plain
 * non-plugin Vite config record. When Vite is installed, import `ViteDevToolsIntegration` from
 * `nitro/vite` to type `config` as Vite's `UserConfig`.
 */
export interface NitroViteDevToolsIntegration<Context = unknown> {
  /** Integration name. */
  name: string;
  /**
   * Non-plugin Vite config. Root `plugins` and `devtools` options are ignored.
   *
   * Without Vite installed, pass plain config options as an object. With Vite installed, use
   * `ViteDevToolsIntegration` from `nitro/vite` via `satisfies` for concrete `UserConfig` typing.
   */
  config?: {
    [key: string]: unknown;
    plugins?: never;
    devtools?: never;
  };
  /** Receives the context of the user's own `vite:devtools` plugin. */
  devtools?: {
    setup(context: Context): void | Promise<void>;
  };
}
