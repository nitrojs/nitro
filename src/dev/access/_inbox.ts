import { watch } from "node:fs";
import { randomBytes } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "pathe";
import { ensureStateDir, readStateFile, writeStateFile } from "./_store.ts";

/**
 * Commands of `nitro approve`, passed to the dev server through files in its state directory
 * (only the current user can write there). The dev server writes a result file for each.
 */
export type ApproveCommand =
  | { action: "code"; code: string; ip?: boolean }
  | { action: "ip"; ip: string }
  | { action: "token" }
  | { action: "reset" };

export interface ApproveResult {
  ok: boolean;
  message: string;
  /** Device token (`--token`), shown once. */
  token?: string;
}

const INBOX = "inbox";
const POLL_INTERVAL = 1000;

/** Send a command to the running dev server and wait for its result. */
export async function sendApproveCommand(
  stateDir: string,
  command: ApproveCommand,
  opts: { timeout?: number } = {}
): Promise<ApproveResult | undefined> {
  const dir = join(stateDir, INBOX);
  const id = randomBytes(8).toString("hex");
  await writeStateFile(dir, `${id}.json`, command);
  const deadline = Date.now() + (opts.timeout ?? 10_000);
  try {
    while (Date.now() < deadline) {
      const result = await readStateFile<ApproveResult>(dir, `${id}.result`);
      if (result) {
        return result;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } finally {
    await rm(join(dir, `${id}.json`), { force: true });
    await rm(join(dir, `${id}.result`), { force: true });
  }
}

/**
 * Handle the commands of `nitro approve` as they arrive. The directory is watched, and polled while
 * `poll()` is true (devices waiting for approval) in case the watcher misses an event.
 *
 * @returns A function stopping it.
 */
export function watchApproveCommands(
  stateDir: string,
  handle: (command: ApproveCommand) => ApproveResult | Promise<ApproveResult>,
  opts: { poll: () => boolean; onError: (error: unknown) => void }
): () => void {
  const dir = join(stateDir, INBOX);
  let closed = false;
  let running: Promise<void> | undefined;
  let again = false;

  const drain = async () => {
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const file of files) {
      if (closed || !/^[\da-f]{16}\.json$/.test(file)) {
        continue;
      }
      const path = join(dir, file);
      const contents = await readFile(path, "utf8").catch(() => undefined);
      if (contents === undefined) {
        continue;
      }
      await rm(path, { force: true });
      let result: ApproveResult;
      try {
        result = await handle(JSON.parse(contents));
      } catch (error) {
        opts.onError(error);
        result = { ok: false, message: "The dev server could not handle the command." };
      }
      await writeStateFile(dir, file.replace(/\.json$/, ".result"), result);
    }
  };
  const check = () => {
    if (closed) {
      return;
    }
    if (running) {
      again = true;
      return;
    }
    running = drain()
      .catch(opts.onError)
      .finally(() => {
        running = undefined;
        if (again) {
          again = false;
          check();
        }
      });
  };

  let watcher: ReturnType<typeof watch> | undefined;
  ensureStateDir(dir).then(
    () => {
      if (closed) {
        return;
      }
      try {
        watcher = watch(dir, { persistent: false }, check);
        watcher.on("error", () => {});
      } catch {
        // Polled only
      }
      check();
    },
    (error) => opts.onError(error)
  );
  const timer = setInterval(() => {
    if (!watcher || opts.poll()) {
      check();
    }
  }, POLL_INTERVAL);
  timer.unref?.();

  return () => {
    closed = true;
    clearInterval(timer);
    watcher?.close();
  };
}
