import type { NetworkInterfaceInfo } from "node:os";
import { colors } from "consola/utils";
import type { ServerOptions } from "srvx";
import { isLocalHost } from "../dev/access/_trust.ts";

export interface DevServerURLs {
  local: string[];
  network: string[];
  /** Whether the server only listens on the local machine. */
  localOnly: boolean;
}

/**
 * Let `--host` be given without a value (listen on all addresses), like in Vite: `--host` at the
 * end or before another flag would otherwise be empty or take the flag as its value.
 */
export function normalizeHostArgs(rawArgs: string[]): string[] {
  return rawArgs.map((arg, i) =>
    arg === "--host" && (rawArgs[i + 1] === undefined || rawArgs[i + 1]!.startsWith("-"))
      ? "--host=true"
      : arg
  );
}

/**
 * Hostname to listen on: `localhost` by default, `undefined` (all addresses) for `true`.
 */
export function resolveDevHostname(host: string | undefined): string | undefined {
  return host === "true" ? undefined : host || "localhost";
}

/**
 * Server options to listen on `hostname`. For all addresses (`undefined`), each runtime gets no
 * hostname, so that srvx does not fall back to the `HOST` env var (`""` fails on Deno, `"::"` on
 * systems without IPv6).
 */
export function devListenOptions(
  hostname: string | undefined
): Pick<ServerOptions, "hostname" | "node" | "bun" | "deno"> {
  if (hostname) {
    return { hostname };
  }
  return { node: { host: undefined }, bun: { hostname: undefined }, deno: { hostname: undefined } };
}

/** URLs to reach a server listening on `hostname` (`undefined` for all addresses). */
export function getDevServerURLs(opts: {
  hostname: string | undefined;
  port: number | string;
  protocol?: string;
  baseURL?: string;
  interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>;
}): DevServerURLs {
  const format = (host: string) =>
    `${opts.protocol || "http:"}//${urlHost(host)}${opts.port ? `:${opts.port}` : ""}${opts.baseURL || "/"}`;
  if (!opts.hostname || isAnyHost(opts.hostname)) {
    const network = Object.values(opts.interfaces || {})
      .flat()
      .filter((info) => info && !info.internal && (info.family === "IPv4" || +info.family === 4))
      .map((info) => format(info!.address));
    return { local: [format("localhost")], network: [...new Set(network)], localOnly: false };
  }
  const url = format(opts.hostname);
  return isLocalHost(urlHost(opts.hostname))
    ? { local: [url], network: [], localOnly: true }
    : { local: [], network: [url], localOnly: false };
}

/** Lines to print once the dev server listens, like Vite does. */
export function formatDevServerURLs(urls: DevServerURLs, opts: { accessControl: boolean }) {
  const { green, bold, cyan, dim } = colors;
  const line = (label: string, value: string) =>
    `  ${green("➜")}  ${bold(label)}${" ".repeat(9 - label.length)}${value}`;
  const lines = [
    ...urls.local.map((url) => line("Local:", cyan(url))),
    ...urls.network.map((url) => line("Network:", cyan(url))),
  ];
  if (urls.localOnly) {
    lines.push(line("Network:", dim(`use ${bold("--host")} to expose`)));
  } else if (opts.accessControl) {
    lines.push(
      `${" ".repeat(14)}${dim("Other devices are asked for an access code shown in this terminal.")}`
    );
  }
  return lines;
}

function isAnyHost(hostname: string): boolean {
  return ["0.0.0.0", "::", "[::]"].includes(hostname);
}

function urlHost(hostname: string): string {
  const name = hostname.replace(/^\[(.*)\]$/, "$1");
  return name.includes(":") ? `[${name}]` : name;
}
