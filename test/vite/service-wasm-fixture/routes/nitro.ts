import { add, addWithImports, isWasm } from "@fixture/wasm-dep";

export default async () => ({
  sum: add(1, 2),
  isWasm,
  sumWithImports: await addWithImports(1, 2),
});
