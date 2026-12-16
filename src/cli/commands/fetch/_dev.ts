import { connect } from "node:net";
import { proxyFetch } from "httpxy";
import { getDevBuildInfo } from "../../../build/info.ts";
import { TOKEN_HEADER } from "../../../dev/access/_request.ts";
import { SERVER_FILE, type ServerStateFile } from "../../../dev/access/_state.ts";
import { readStateFile, resolveStateDir } from "../../../dev/access/_store.ts";

export interface RunningDevServer {
  pid: number;
  url: string;
  /** Token that the dev server trusts as the local machine (with any `Host`). */
  token?: string;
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
  const state = await readStateFile<ServerStateFile>(resolveStateDir(rootDir), SERVER_FILE);
  return { pid: dev.pid, url: dev.url, token: state?.pid === dev.pid ? state.token : undefined };
}

/** Send the request to the dev server, keeping the host of the request URL. */
export function fetchDevServer(dev: RunningDevServer, request: Request): Promise<Response> {
  const url = new URL(dev.url);
  const addr = addressOf(url);
  const headers = new Headers(request.headers);
  if (dev.token && !headers.has(TOKEN_HEADER)) {
    headers.set(TOKEN_HEADER, dev.token);
  }
  if (url.protocol !== "https:") {
    return proxyFetch(addr, request, { headers });
  }
  if (addr.host === "localhost") {
    url.hostname = "localhost";
  }
  return proxyFetch(url.origin, request, { headers });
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
