import { Cron } from "croner";
import { HTTPError } from "h3";
import type {
  NitroShutdownContext,
  Task,
  TaskContext,
  TaskEvent,
  TaskPayload,
  TaskResult,
} from "nitro/types";
import { useNitroApp, useNitroHooks } from "./app.ts";
import { scheduledTasks, scheduleRunner, tasks } from "#nitro/virtual/tasks";

/** @experimental */
export function defineTask<RT = unknown>(def: Task<RT>): Task<RT> {
  if (typeof def.run !== "function") {
    def.run = () => {
      throw new TypeError("Task must implement a `run` method!");
    };
  }
  return def;
}

const __runningTasks__: { [name: string]: Promise<TaskResult<any>> | undefined } = {};
let __shutdownWaitUntil__: NitroShutdownContext["waitUntil"] | undefined;

/** @experimental */
export async function runTask<RT = unknown>(
  name: string,
  { payload = {}, context = {} }: { payload?: TaskPayload; context?: TaskContext } = {}
): Promise<TaskResult<RT>> {
  if (__runningTasks__[name]) {
    return __runningTasks__[name];
  }

  if (!(name in tasks)) {
    throw new HTTPError({
      message: `Task \`${name}\` is not available!`,
      status: 404,
    });
  }

  if (!tasks[name].resolve) {
    throw new HTTPError({
      message: `Task \`${name}\` is not implemented!`,
      status: 501,
    });
  }

  const taskEvent: TaskEvent = { name, payload, context };
  const running = tasks[name].resolve().then((handler) => (handler as Task<RT>).run(taskEvent));
  __runningTasks__[name] = running;
  __shutdownWaitUntil__?.(running.catch(() => {}));

  try {
    return await running;
  } finally {
    delete __runningTasks__[name];
  }
}

/**
 * Starts the Cron jobs of the scheduled tasks and returns a function that stops them.
 *
 * @experimental
 */
export function startScheduleRunner({
  waitUntil,
}: {
  waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
} = {}): () => void {
  const hooks = useNitroHooks();
  const cronJobs: Cron[] = [];
  const unhooks = [
    hooks.hook("shutdown", ({ waitUntil, signal }) => {
      stopCronJobs(cronJobs);
      __shutdownWaitUntil__ = waitUntil;
      waitUntil(Promise.allSettled(Object.values(__runningTasks__)));
      signal.addEventListener("abort", warnRunningTasks, { once: true });
    }),
  ];
  const stop = () => {
    stopCronJobs(cronJobs);
    for (const unhook of unhooks.splice(0)) {
      unhook();
    }
  };

  if (!scheduleRunner || !scheduledTasks || scheduledTasks.length === 0 || process.env.TEST) {
    return stop;
  }

  unhooks.push(hooks.hook("close", () => stopCronJobs(cronJobs)));

  for (const schedule of scheduledTasks) {
    cronJobs.push(
      new Cron(schedule.cron, async () => {
        try {
          await useNitroApp().ready;
        } catch {
          // Plugin initialization failed and was already reported
          return;
        }
        const payload: TaskPayload = {
          scheduledTime: Date.now(),
        };
        await Promise.all(
          schedule.tasks.map((name) =>
            runTask(name, {
              payload,
              context: { waitUntil },
            }).catch((error) => {
              console.error(`Error while running scheduled task "${name}"`, error);
            })
          )
        );
      })
    );
  }

  return stop;
}

/** @experimental */
export function getCronTasks(cron: string): string[] {
  return (scheduledTasks || []).find((task) => task.cron === cron)?.tasks || [];
}

/** @experimental */
export async function runCronTasks(
  cron: string,
  ctx: { payload?: TaskPayload; context?: TaskContext }
): Promise<TaskResult[]> {
  await useNitroApp().ready;
  const names = getCronTasks(cron);
  // Settle every task before reporting: a failing task must not settle the
  // `waitUntil` promise while the other tasks are still running.
  const settled = await Promise.allSettled(names.map((name) => runTask(name, ctx)));

  const results: TaskResult[] = [];
  const errors: unknown[] = [];
  const failedNames: string[] = [];

  for (const [index, outcome] of settled.entries()) {
    if (outcome.status === "fulfilled") {
      results.push(outcome.value);
      continue;
    }
    const name = names[index];
    console.error(`Error while running scheduled task "${name}"`, outcome.reason);
    errors.push(outcome.reason);
    failedNames.push(name);
  }

  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(
      errors,
      `Error while running scheduled tasks: ${failedNames.join(", ")}`
    );
  }

  return results;
}

function stopCronJobs(cronJobs: Cron[]): void {
  for (const job of cronJobs.splice(0)) {
    try {
      job.stop();
    } catch (error) {
      console.error("Error while stopping scheduled task", error);
    }
  }
}

function warnRunningTasks(): void {
  const names = Object.keys(__runningTasks__).map((name) => `\`${name}\``);
  if (names.length > 0) {
    console.warn(`[nitro] Tasks still running after the shutdown timeout: ${names.join(", ")}`);
  }
}
