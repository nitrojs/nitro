import { readFile } from "node:fs/promises";
import type { Plugin } from "rollup";

/**
 * Load the source maps of service outputs (e.g. SSR), which are bundled a second time into the
 * server. Without them, the final maps stop at the intermediate files.
 */
export function serviceSourcemap(servicesDir: string): Plugin {
  const prefix = `${servicesDir}/`;
  return {
    name: "nitro:service-sourcemap",
    load: {
      filter: { id: /\/vite\/services\// },
      async handler(id) {
        if (!id.startsWith(prefix)) {
          return;
        }
        const map = await readFile(`${id}.map`, "utf8").catch(() => undefined);
        if (!map) {
          return;
        }
        return { code: await readFile(id, "utf8"), map };
      },
    },
  };
}
