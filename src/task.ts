import http from "node:http";
import https from "node:https";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "pathe";
import { joinURL, withBase, withQuery } from "ufo";

import type { QueryObject } from "ufo";
import type { RequestOptions } from "node:http";
import type { NitroBuildInfo, TaskEvent, TaskMeta, TaskRunnerOptions } from "nitro/types";
import type { WorkerAddress } from "env-runner";
import { TOKEN_HEADER } from "./dev/access/_request.ts";
import { createLocalToken } from "./dev/access/_store.ts";

/** @experimental */
export async function runTask(
  taskEvent: TaskEvent,
  opts?: TaskRunnerOptions
): Promise<{ result: unknown }> {
  const ctx = await _getTasksContext(opts);
  const result = await ctx.devFetch(`_nitro/tasks/${taskEvent.name}`, {
    method: "POST",
    body: taskEvent,
  });
  return result;
}

/** @experimental */
export async function listTasks(opts?: TaskRunnerOptions) {
  const ctx = await _getTasksContext(opts, { defaultTimeout: 30_000 });
  const res = (await ctx.devFetch("_nitro/tasks")) as {
    tasks: Record<string, { meta: TaskMeta }>;
  };
  return res.tasks;
}

// --- module internal ---

const _devHint = `(is dev server running?)`;

async function _getTasksContext(
  opts?: TaskRunnerOptions,
  internalOpts?: { defaultTimeout?: number }
) {
  const cwd = resolve(process.cwd(), opts?.cwd || ".");
  const timeout = opts?.timeout ?? internalOpts?.defaultTimeout;

  // The dev server writes it to `<rootDir>/node_modules/.nitro`, whatever `buildDir` is
  const candidates = [
    resolve(cwd, opts?.buildDir || "node_modules/.nitro", "nitro.dev.json"),
    resolve(cwd, "node_modules/.nitro/nitro.dev.json"),
  ];
  const buildInfoPath = candidates.find((path) => existsSync(path));
  if (!buildInfoPath) {
    throw new Error(`Missing info file: \`${candidates[0]}\` ${_devHint}`);
  }

  const buildInfo = JSON.parse(await readFile(buildInfoPath, "utf8")) as NitroBuildInfo;
  const dev = buildInfo.dev;
  const devURL = dev?.url && URL.canParse(dev.url) ? new URL(dev.url) : undefined;

  if (!dev?.pid || (!devURL && !dev.workerAddress)) {
    throw new Error(`Missing dev server info in: \`${buildInfoPath}\` ${_devHint}`);
  }

  if (!_pidIsRunning(dev.pid)) {
    throw new Error(`Dev server is not running (pid: ${dev.pid})`);
  }

  // The dev server (or its worker, when the dev server does not listen) trusts a short-lived local
  // token, written next to the dev info
  const accessDir = join(dirname(buildInfoPath), "dev-access");
  const target = devURL ? _devServerTarget(devURL) : _workerTarget(dev.workerAddress!);

  const devFetch = async <T = any>(
    path: string,
    options?: {
      method?: RequestOptions["method"];
      query?: QueryObject;
      body?: unknown;
    }
  ) => {
    const local = await createLocalToken(accessDir).catch((error) => {
      throw new Error(
        `Cannot write a local token to \`${accessDir}\` (${error?.code || error?.message}): run the command as a user who can write to the project.`
      );
    });
    return new Promise<T>((resolve, reject) => {
      let url = withBase(joinURL(dev.baseURL || "/", path), target.baseURL);
      if (options?.query) {
        url = withQuery(url, options.query);
      }

      const request = (target.https ? https : http).request(
        url,
        {
          method: options?.method,
          socketPath: target.socketPath,
          // Only for the dev server on this machine (often with a self-signed certificate)
          ...(target.https ? { rejectUnauthorized: !target.own } : {}),
          // Omit when unset: the default agent still emits `timeout` after its own 5s idle timeout
          ...(timeout ? { timeout } : {}),
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            [TOKEN_HEADER]: local.token,
          },
        },
        (response) => {
          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
            response.resume();
            reject(
              new Error(
                response.statusCode === 403
                  ? `The dev server refused the request (403 ${response.statusMessage}): run the command on the machine of the dev server, from its project directory.`
                  : response.statusMessage
              )
            );
            return;
          }

          let data = "";
          response
            .on("data", (chunk) => (data += chunk))
            // Response of tasks is always JSON
            .on("end", () => {
              try {
                resolve(JSON.parse(data));
              } catch {
                reject(
                  new Error(
                    `\`${url}\` answered ${response.statusCode} with a body that is not JSON.`
                  )
                );
              }
            })
            .on("error", (e) => reject(e));
        }
      );

      if (timeout) {
        request.on("timeout", () => {
          request.destroy(new Error(`Request timed out after ${timeout}ms ${_devHint}`));
        });
      }
      request.on("error", (e) => reject(e));

      if (options?.body) {
        request.write(JSON.stringify(options.body));
      }
      request.end();
    }).finally(local.release);
  };

  return {
    buildInfo,
    devFetch,
  };
}

interface _Target {
  baseURL: string;
  socketPath?: string;
  https?: boolean;
  /** The dev server is on this machine (its TLS certificate is not checked). */
  own?: boolean;
}

function _devServerTarget(url: URL): _Target {
  const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
  // Listening on all addresses (not connectable on Windows)
  if (hostname === "::" || hostname === "0.0.0.0") {
    url.hostname = "localhost";
  }
  const own = url.hostname === "localhost" || _isOwnAddress(hostname);
  return { baseURL: url.origin, https: url.protocol === "https:", own };
}

function _workerTarget(addr: WorkerAddress): _Target {
  const host = addr.host && !["::", "0.0.0.0"].includes(addr.host) ? addr.host : "localhost";
  return {
    baseURL: `http://${host.includes(":") ? `[${host}]` : host}:${addr.port || "3000"}`,
    socketPath: addr.socketPath,
  };
}

function _isOwnAddress(address: string) {
  if (address === "::1" || address.startsWith("127.")) {
    return true;
  }
  return Object.values(networkInterfaces()).some((list) =>
    list?.some((i) => i.address === address)
  );
}

function _pidIsRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
