import http from "node:http";
import https from "node:https";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "pathe";
import { withBase, withQuery } from "ufo";

import type { QueryObject } from "ufo";
import type { RequestOptions } from "node:http";
import type { NitroBuildInfo, TaskEvent, TaskMeta, TaskRunnerOptions } from "nitro/types";

/** @experimental */
export async function runTask(
  taskEvent: TaskEvent,
  opts?: TaskRunnerOptions
): Promise<{ result: unknown }> {
  const ctx = await _getTasksContext(opts);
  const result = await ctx.devFetch(`/_nitro/tasks/${taskEvent.name}`, {
    method: "POST",
    body: taskEvent,
  });
  return result;
}

/** @experimental */
export async function listTasks(opts?: TaskRunnerOptions) {
  const ctx = await _getTasksContext(opts, { defaultTimeout: 30_000 });
  const res = (await ctx.devFetch("/_nitro/tasks")) as {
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
  const buildDir = resolve(cwd, opts?.buildDir || "node_modules/.nitro");
  const timeout = opts?.timeout ?? internalOpts?.defaultTimeout;

  const buildInfoPath = resolve(buildDir, "nitro.dev.json");
  if (!existsSync(buildInfoPath)) {
    throw new Error(`Missing info file: \`${buildInfoPath}\` ${_devHint}`);
  }

  const buildInfo = JSON.parse(await readFile(buildInfoPath, "utf8")) as NitroBuildInfo;

  if (!buildInfo.dev?.pid || !(buildInfo.dev.url || buildInfo.dev.workerAddress)) {
    throw new Error(`Missing dev server info in: \`${buildInfoPath}\` ${_devHint}`);
  }

  if (!_pidIsRunning(buildInfo.dev.pid)) {
    throw new Error(`Dev server is not running (pid: ${buildInfo.dev.pid})`);
  }

  // The dev server restricts the tasks routes to local requests. Its worker only answers the
  // dev server (env-runner), so it is only used without a listening dev server.
  const devURL = buildInfo.dev.url ? new URL(buildInfo.dev.url) : undefined;
  if (devURL && (devURL.hostname === "[::]" || devURL.hostname === "0.0.0.0")) {
    devURL.hostname = "localhost";
  }
  const workerAddress = devURL ? undefined : buildInfo.dev.workerAddress;
  const baseURL =
    devURL?.origin ||
    `http://${workerAddress?.host || "localhost"}:${workerAddress?.port || "3000"}`;
  const socketPath = workerAddress?.socketPath;
  const secure = devURL?.protocol === "https:";

  const devFetch = <T = any>(
    path: string,
    options?: {
      method?: RequestOptions["method"];
      query?: QueryObject;
      body?: unknown;
    }
  ) => {
    return new Promise<T>((resolve, reject) => {
      let url = withBase(path, baseURL);
      if (options?.query) {
        url = withQuery(url, options.query);
      }

      const request = (secure ? https : http).request(
        url,
        {
          socketPath,
          // Dev servers may use self-signed certificates
          ...(secure ? { rejectUnauthorized: false } : {}),
          method: options?.method,
          // Omit when unset: the default agent still emits `timeout` after its own 5s idle timeout
          ...(timeout ? { timeout } : {}),
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
        },
        (response) => {
          if (!response.statusCode || (response.statusCode >= 400 && response.statusCode < 600)) {
            reject(
              new Error(
                `Request to \`${path}\` failed with status ${response.statusCode} ${response.statusMessage || ""}`.trim()
              )
            );
            return;
          }

          let data = "";
          response
            .on("data", (chunk) => (data += chunk))
            // Response of tasks is always JSON
            .on("end", () => resolve(JSON.parse(data)))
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
    });
  };

  return {
    buildInfo,
    devFetch,
  };
}

function _pidIsRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
