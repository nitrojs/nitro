import type { Plugin } from "rollup";
import { unwasm, type UnwasmPluginOptions } from "unwasm/plugin";

// The output hooks of `unwasm` only rewrite the imports of `.wasm` files emitted with `esmImport`
const UNWASM_EXTERNAL_MARKER = "unwasm:external:";

export function wasm(opts: UnwasmPluginOptions): Plugin {
  const plugin = unwasm(opts) as unknown as Plugin;
  if (!opts.esmImport) {
    delete plugin.renderChunk;
    delete plugin.generateBundle;
  } else if (typeof plugin.renderChunk === "function") {
    plugin.renderChunk = {
      filter: { code: UNWASM_EXTERNAL_MARKER },
      handler: plugin.renderChunk,
    } as Plugin["renderChunk"];
  }
  return plugin;
}
