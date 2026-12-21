import { add, isWasm } from "@fixture/wasm-dep";

export default () => ({ sum: add(1, 2), isWasm });
