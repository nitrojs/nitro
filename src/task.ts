import http from "node:http";
import https from "node:https";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "pathe";
import { withBase, withQuery } from "ufo";

import type { QueryObject } from "ufo";
import type { RequestOptions } from "node:http";
import type { NitroBuildInfo, TaskEvent, TaskMeta, TaskRunnerOptions } from "nitro/types";
import { TOKEN_HEADER } from "./dev/access/_request.ts";
import { createLocalToken } from "./dev/access/_store.ts";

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

  if (!buildInfo.dev?.pid || !buildInfo.dev?.url || !URL.canParse(buildInfo.dev.url)) {
    throw new Error(`Missing dev server info in: \`${buildInfoPath}\` ${_devHint}`);
  }

  if (!_pidIsRunning(buildInfo.dev.pid)) {
    throw new Error(`Dev server is not running (pid: ${buildInfo.dev.pid})`);
  }

  // Through the dev server, trusted like the local machine with a short-lived token
  const devURL = new URL(buildInfo.dev.url);
  if (devURL.hostname === "[::]" || devURL.hostname === "0.0.0.0") {
    devURL.hostname = "localhost";
  }
  const baseURL = devURL.origin;

  const devFetch = async <T = any>(
    path: string,
    options?: {
      method?: RequestOptions["method"];
      query?: QueryObject;
      body?: unknown;
    }
  ) => {
    const local = await createLocalToken(cwd);
    return new Promise<T>((resolve, reject) => {
      let url = withBase(path, baseURL);
      if (options?.query) {
        url = withQuery(url, options.query);
      }

      const request = (devURL.protocol === "https:" ? https : http).request(
        url,
        {
          method: options?.method,
          // The local dev server (often with a self-signed certificate)
          rejectUnauthorized: false,
          // Omit when unset: the default agent still emits `timeout` after its own 5s idle timeout
          ...(timeout ? { timeout } : {}),
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            [TOKEN_HEADER]: local.token,
          },
        },
        (response) => {
          if (!response.statusCode || (response.statusCode >= 400 && response.statusCode < 600)) {
            reject(new Error(response.statusMessage));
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
    }).finally(local.release);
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
