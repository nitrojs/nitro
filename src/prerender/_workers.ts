import type { EnvServer } from "env-runner";

export type Prerenderer = Pick<EnvServer, "fetch" | "close">;

/**
 * Start `count` prerender workers and send each request to the one with the fewest in flight.
 *
 * If a worker fails to start, the others are closed and the error is thrown.
 */
export async function startPrerenderWorkers(
  start: () => Promise<EnvServer>,
  count: number
): Promise<Prerenderer> {
  const started = await Promise.allSettled(
    Array.from({ length: count }, () => start().then(waitForWorker))
  );
  const workers = started.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : []
  );
  const failed = started.find((result) => result.status === "rejected");
  if (failed) {
    await Promise.all(workers.map((worker) => worker.close()));
    throw failed.reason;
  }
  if (workers.length === 1) {
    return workers[0]!;
  }

  const inFlight = workers.map(() => 0);
  return {
    async fetch(...args) {
      const index = inFlight.indexOf(Math.min(...inFlight));
      inFlight[index]!++;
      try {
        return await workers[index]!.fetch(...args);
      } finally {
        inFlight[index]!--;
      }
    },
    async close() {
      await Promise.all(workers.map((worker) => worker.close()));
    },
  };
}

async function waitForWorker(worker: EnvServer): Promise<EnvServer> {
  // `fetch()` gives up on the worker after ~3s, so wait until it is ready before rendering
  // routes (allowing slow cold imports up to 60s). A worker failing to start closes its runner,
  // which fails the build right away.
  let onClose: ((runner: unknown, cause?: unknown) => void) | undefined;
  try {
    await Promise.race([
      worker.waitForReady(60_000),
      new Promise<never>((_resolve, reject) => {
        onClose = (_runner, cause) =>
          reject(cause ?? new Error("Prerender worker closed before becoming ready"));
        worker.onClose(onClose);
      }),
    ]);
  } catch (error) {
    await worker.close();
    throw error;
  } finally {
    worker.offClose(onClose!);
  }
  return worker;
}
