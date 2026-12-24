import { connect } from "node:net";
import { proxyFetch } from "httpxy";
import { getDevBuildInfo } from "../../../build/info.ts";
import { normalizeIP } from "../../../dev/access/_ip.ts";
import { TOKEN_HEADER } from "../../../dev/access/_request.ts";
import { accessDir, createLocalToken } from "../../../dev/access/_store.ts";

export interface RunningDevServer {
  pid: number;
  url: string;
  rootDir: string;
}

/** The dev server of the project, if it is running (with the env name) and accepts connections. */
export async function findDevServer(
  rootDir: string,
  opts: { envName?: string } = {}
): Promise<RunningDevServer | undefined> {
  const buildInfo = await getDevBuildInfo(rootDir);
  const dev = buildInfo?.dev;
  if (
    !dev?.url ||
    !URL.canParse(dev.url) ||
    (opts.envName && opts.envName !== buildInfo?.envName) ||
    !(await isListening(new URL(dev.url)))
  ) {
    return;
  }
  return { pid: dev.pid, url: dev.url, rootDir };
}

/**
 * Send the request to the dev server, keeping the host of the request URL. It is trusted like the
 * local machine with a short-lived token, which only a local user can create.
 */
export async function fetchDevServer(dev: RunningDevServer, request: Request): Promise<Response> {
  const url = new URL(dev.url);
  const addr = addressOf(url);
  const headers = new Headers(request.headers);
  const local = headers.has(TOKEN_HEADER)
    ? undefined
    : await createLocalToken(accessDir(dev.rootDir)).catch(() => undefined);
  if (local) {
    headers.set(TOKEN_HEADER, local.token);
  }
  if (url.protocol === "https:" && addr.host === "localhost") {
    url.hostname = "localhost";
  }
  try {
    return await proxyFetch(url.protocol === "https:" ? url.origin : addr, request, { headers });
  } finally {
    await local?.release();
  }
}

/** URL of the dev server to show, with `localhost` for `127.0.0.1`, `::1` or all addresses. */
export function displayDevServerURL(devURL: string): string {
  const url = new URL(devURL);
  const { host } = addressOf(url);
  const ip = normalizeIP(host);
  if (host === "localhost" || ip === "127.0.0.1" || ip === "::1") {
    url.hostname = "localhost";
  }
  return url.href;
}

function addressOf(url: URL) {
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  return {
    // Listening on all addresses (not connectable on Windows)
    host: host === "::" || host === "0.0.0.0" ? "localhost" : host,
    port: Number(url.port) || (url.protocol === "https:" ? 443 : 80),
  };
}

/** Whether a server accepts connections on the URL (the dev info can outlive it). */
function isListening(url: URL): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(addressOf(url));
    socket.setTimeout(1000);
    const done = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });
}
