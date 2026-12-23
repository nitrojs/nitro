// @ts-ignore
import { add } from "./own.wasm";
// @ts-ignore
import module from "./own.wasm?module";

export const own = async () => {
  const instance = await WebAssembly.instantiate(module as WebAssembly.Module);
  return { add: add(3, 1), module: (instance.exports as any).add(3, 1) };
};
