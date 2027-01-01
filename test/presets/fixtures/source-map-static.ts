export function staticSourceMapStack() {
  return new Error("static source map error").stack!.replace(/\\/g, "/");
}
