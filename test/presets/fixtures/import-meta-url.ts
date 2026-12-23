import { defineHandler } from "nitro";

// Module-level `new URL(x, import.meta.url)` must not throw on Workers where
// `import.meta.url` is `undefined`. See https://github.com/nitrojs/nitro/issues/5148
const resolveFromMeta = (path: string) =>
  new URL(/* webpackIgnore: true */ path, import.meta.url).href;
const staticUrl = new URL("../../fixture/server/files/test.txt", import.meta.url).href;
const dynamicUrl = resolveFromMeta("./font.woff2");

export default defineHandler(() => ({
  staticUrl,
  dynamicUrl,
}));
