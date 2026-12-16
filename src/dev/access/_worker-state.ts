import type { Nitro } from "nitro/types";
import { readStateFile, resolveStateDir, writeStateFile } from "./_store.ts";

const WORKER_FILE = "worker.json";

interface WorkerState {
  pid: number;
  secret: string;
}

let writes: Promise<void> = Promise.resolve();

/** Keep the secret of the current dev worker for `nitro task`, which talks to the worker directly. */
export function writeWorkerState(nitro: Nitro, secret: string) {
  const dir = resolveStateDir(nitro.options.rootDir);
  writes = writes
    .then(() => writeStateFile(dir, WORKER_FILE, { pid: process.pid, secret }))
    .catch((error) => {
      nitro.logger.warn(`Failed to save the dev worker state: ${error?.message || error}`);
    });
}

/** Secret of the dev worker of the project, when its dev server process is `pid`. */
export async function readWorkerSecret(rootDir: string, pid: number): Promise<string | undefined> {
  const state = await readStateFile<WorkerState>(resolveStateDir(rootDir), WORKER_FILE);
  return state?.pid === pid && typeof state.secret === "string" ? state.secret : undefined;
}
