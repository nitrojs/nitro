import { add, isWasm } from "@fixture/wasm-dep";

export default {
  fetch: () => Response.json({ sum: add(1, 2), isWasm }),
};
