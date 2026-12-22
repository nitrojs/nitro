import type { Nitro } from "nitro/types";
import { consola } from "consola";
import { hasServerEntryDefaultExport } from "../build/virtual/server-entry.ts";

const WAIT_NOTICE_DELAY = 3000;

/** Whether the server entry can export a `port` (only known for sure once it is evaluated). */
export async function mayHaveEntryPort(nitro: Nitro): Promise<boolean> {
  const { serverEntry } = nitro.options;
  return (
    !!serverEntry && serverEntry.format !== "node" && (await hasServerEntryDefaultExport(nitro))
  );
}

/**
 * Handle the port reported by each dev worker: `listen` is called once, with the first one. The
 * dev server keeps its port when a later worker reports another one.
 */
export function createEntryPortListener(
  nitro: Pick<Nitro, "logger" | "hooks">,
  listen: (port: number | undefined) => void
): (port: number | string | undefined) => void {
  let listening = false;
  let bound: number | undefined;
  let last: number | undefined;
  let notice: NodeJS.Timeout | undefined;
  nitro.hooks.hookOnce("dev:reload", () => {
    if (!listening) {
      notice = setTimeout(() => {
        nitro.logger.info(
          "Waiting for the server entry to start, as it can set the port. Use `--port` to listen right away."
        );
      }, WAIT_NOTICE_DELAY);
    }
  });
  nitro.hooks.hookOnce("close", () => clearTimeout(notice));
  return (value) => {
    const port = resolveEntryPort(value, nitro.logger);
    if (!listening) {
      listening = true;
      clearTimeout(notice);
      bound = last = port;
      listen(port);
    } else if (port !== undefined && port !== last) {
      last = port;
      if (port !== bound) {
        nitro.logger.info(
          `The server entry now sets port \`${port}\`. Restart the dev server to listen on it.`
        );
      }
    }
  };
}

/** Port exported by the server entry, or `undefined` (with a warning) for an invalid one. */
export function resolveEntryPort(
  value: number | string | undefined,
  logger: Pick<Nitro["logger"], "warn"> = consola
): number | undefined {
  if (value === undefined) {
    return;
  }
  const port = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof port === "number" && Number.isInteger(port) && port >= 0 && port <= 65_535) {
    return port;
  }
  logger.warn(`Ignoring the invalid \`port\` of the server entry: \`${value}\`.`);
}
