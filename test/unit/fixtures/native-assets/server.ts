import { readFile } from "node:fs/promises";

const urls = {
  text: new URL("./assets/space%20file.txt", import.meta.url),
  svg: new URL("./assets/icon.svg", import.meta.url),
  json: new URL("./assets/data.json", import.meta.url),
  wasm: new URL("./assets/module.wasm", import.meta.url),
  search: new URL("./assets/a.txt?v=1", import.meta.url),
  hash: new URL("./assets/a.txt#frag", import.meta.url),
};

export default {
  fetch: async () =>
    Response.json({
      urls: Object.fromEntries(Object.entries(urls).map(([key, url]) => [key, url.href])),
      contents: {
        text: await readFile(urls.text, "utf8"),
        svg: await readFile(urls.svg, "utf8"),
        json: JSON.parse(await readFile(urls.json, "utf8")),
        wasm: [...(await readFile(urls.wasm))],
      },
    }),
};
