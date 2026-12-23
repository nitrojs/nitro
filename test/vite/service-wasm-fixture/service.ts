import { add, addWithImports, isWasm } from "@fixture/wasm-dep";
import wasmUrl from "./node_modules/@fixture/wasm-dep/add.wasm?url";

export default {
  fetch: async () =>
    Response.json({
      sum: add(1, 2),
      isWasm,
      sumWithImports: await addWithImports(1, 2),
      urlType: typeof wasmUrl,
    }),
};
