import type { Nitro } from "nitro/types";
import { hasServerEntryDefaultExport } from "../build/virtual/server-entry.ts";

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
  nitro: Pick<Nitro, "logger">,
  listen: (port: number | undefined) => void
): (port: number | string | undefined) => void {
  let listening = false;
  let current: number | undefined;
  return (value) => {
    const port = parsePort(value);
    if (value !== undefined && port === undefined) {
      nitro.logger.warn(`Ignoring the invalid \`port\` of the server entry: \`${value}\`.`);
    }
    if (!listening) {
      listening = true;
      current = port;
      listen(port);
    } else if (port !== undefined && port !== current) {
      current = port;
      nitro.logger.info(
        `The server entry now sets port \`${port}\`. Restart the dev server to listen on it.`
      );
    }
  };
}

function parsePort(value: number | string | undefined): number | undefined {
  const port = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof port === "number" && Number.isInteger(port) && port >= 0 && port <= 65_535
    ? port
    : undefined;
}
