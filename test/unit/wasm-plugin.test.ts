import { describe, expect, it } from "vitest";
import { wasm } from "../../src/build/plugins/wasm.ts";

describe("wasm plugin", () => {
  it("has no output hooks without `esmImport`", () => {
    const plugin = wasm({});
    expect(plugin.transform).toBeDefined();
    expect(plugin.renderChunk).toBeUndefined();
    expect(plugin.generateBundle).toBeUndefined();
  });

  it("only renders chunks importing `.wasm` files with `esmImport`", () => {
    const plugin = wasm({ esmImport: true });
    expect(plugin.generateBundle).toBeDefined();
    expect(plugin.renderChunk).toMatchObject({
      filter: { code: "unwasm:external:" },
      handler: expect.any(Function),
    });
  });
});
