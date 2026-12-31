import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { closeHookMock, cronMock, cronStopMock, virtualTasks, runTaskMock } = vi.hoisted(() => {
  const cronStopMock = vi.fn();
  const runTaskMock = vi.fn();
  const scheduledTasks = [
    { cron: "*/5 * * * *", tasks: ["test"] },
    { cron: "*/10 * * * *", tasks: ["test"] },
  ];
  return {
    virtualTasks: {
      scheduleRunner: true,
      scheduledTasks,
      initialScheduledTasks: scheduledTasks,
      tasks: {
        test: {
          resolve: async () => ({ run: runTaskMock }),
        },
        other: {
          resolve: async () => ({ run: runTaskMock }),
        },
        a: {
          resolve: async () => ({ run: runTaskMock }),
        },
        b: {
          resolve: async () => ({ run: runTaskMock }),
        },
        c: {
          resolve: async () => ({ run: runTaskMock }),
        },
      } as Record<string, any>,
    },
    closeHookMock: vi.fn((..._args: any[]) => vi.fn()),
    cronMock: vi.fn(function () {
      return { stop: cronStopMock };
    }),
    cronStopMock,
    runTaskMock,
  };
});

vi.mock("croner", () => ({ Cron: cronMock }));
vi.mock("../../src/runtime/internal/app.ts", () => ({
  useNitroApp: () => ({ ready: Promise.resolve() }),
  useNitroHooks: () => ({ hook: closeHookMock }),
}));
vi.mock("#nitro/virtual/tasks", () => ({
  get scheduledTasks() {
    return virtualTasks.scheduledTasks;
  },
  get scheduleRunner() {
    return virtualTasks.scheduleRunner;
  },
  get tasks() {
    return virtualTasks.tasks;
  },
}));

import { runCronTasks, startScheduleRunner } from "../../src/runtime/internal/task.ts";
import tasksTemplate from "../../src/build/virtual/tasks.ts";

describe("startScheduleRunner", () => {
  beforeEach(() => {
    vi.stubEnv("TEST", "");
    vi.clearAllMocks();
    virtualTasks.scheduleRunner = true;
    virtualTasks.scheduledTasks = virtualTasks.initialScheduledTasks;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("creates a Cron job for each schedule", () => {
    startScheduleRunner();

    expect(cronMock).toHaveBeenCalledTimes(2);
    expect(cronMock).toHaveBeenCalledWith("*/5 * * * *", expect.any(Function));
    expect(cronMock).toHaveBeenCalledWith("*/10 * * * *", expect.any(Function));
  });

  it("does not schedule tasks when the schedule runner is disabled", () => {
    virtualTasks.scheduleRunner = false;
    startScheduleRunner();

    expect(cronMock).not.toHaveBeenCalled();
    expect(getHook("close")).toBeTypeOf("function");
    expect(getHook("dev:reload")).toBeTypeOf("function");
  });

  it("stops the schedule runner when the Nitro app closes", () => {
    startScheduleRunner();

    expect(closeHookMock).toHaveBeenCalledWith("close", expect.any(Function));

    const closeScheduleRunner = getHook("close")!;
    closeScheduleRunner();

    expect(cronStopMock).toHaveBeenCalledTimes(2);
  });

  it("stops the schedule runner before a dev reload", () => {
    startScheduleRunner();

    const reloadScheduleRunner = getHook("dev:reload")!;
    reloadScheduleRunner();

    expect(cronStopMock).toHaveBeenCalledTimes(2);
    for (const { value: unhook } of closeHookMock.mock.results) {
      expect(unhook).toHaveBeenCalledOnce();
    }
  });

  it("continues stopping schedules when one Cron job fails to stop", () => {
    const error = new Error("stop failed");
    const firstStopMock = vi.fn(() => {
      throw error;
    });
    const secondStopMock = vi.fn();
    const consoleErrorMock = vi.spyOn(console, "error").mockImplementation(() => {});
    cronMock
      .mockImplementationOnce(function () {
        return { stop: firstStopMock };
      })
      .mockImplementationOnce(function () {
        return { stop: secondStopMock };
      });

    startScheduleRunner();
    const closeScheduleRunner = getHook("close")!;

    expect(() => closeScheduleRunner()).not.toThrow();
    expect(firstStopMock).toHaveBeenCalledOnce();
    expect(secondStopMock).toHaveBeenCalledOnce();
    expect(consoleErrorMock).toHaveBeenCalledWith("Error while stopping scheduled task", error);
  });

  it("returns a function that stops the Cron jobs and removes the hooks", () => {
    const stop = startScheduleRunner();
    stop();

    expect(cronStopMock).toHaveBeenCalledTimes(2);
    expect(closeHookMock).toHaveBeenCalledTimes(3);
    for (const { value: unhook } of closeHookMock.mock.results) {
      expect(unhook).toHaveBeenCalledOnce();
    }
  });

  it("generates a fresh payload with its own scheduledTime on each run", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    startScheduleRunner();

    const cronCallback = (cronMock.mock.calls as any)[0][1] as () => Promise<void>;

    // First run
    await cronCallback();
    expect(runTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "test",
        payload: { scheduledTime: 1_000_000 },
      })
    );

    // Second run with updated time
    now = 2_000_000;
    await cronCallback();
    expect(runTaskMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: "test",
        payload: { scheduledTime: 2_000_000 },
      })
    );
  });
});

describe("shutdown hook", () => {
  beforeEach(() => {
    vi.stubEnv("TEST", "");
    vi.clearAllMocks();
    vi.resetModules();
    virtualTasks.scheduleRunner = true;
    virtualTasks.scheduledTasks = virtualTasks.initialScheduledTasks;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function setup() {
    const { runTask, startScheduleRunner } = await import("../../src/runtime/internal/task.ts");
    startScheduleRunner();
    const controller = new AbortController();
    const shutdown = async () => {
      const pending = new Set<Promise<unknown>>();
      getHook("shutdown")!({
        waitUntil: (promise: Promise<unknown>) => pending.add(promise),
        signal: controller.signal,
      });
      let size: number;
      do {
        size = pending.size;
        await Promise.all(pending);
      } while (pending.size !== size);
    };
    return { runTask, shutdown, abort: () => controller.abort() };
  }

  it("stops the schedules, then waits for running tasks", async () => {
    const events: string[] = [];
    const task = deferred();
    runTaskMock.mockImplementationOnce(() => task.promise.then(() => events.push("task")));
    cronStopMock.mockImplementation(() => events.push("stop"));
    const { runTask, shutdown } = await setup();

    const result = runTask("test");
    await vi.waitFor(() => expect(runTaskMock).toHaveBeenCalled());
    const done = shutdown().then(() => events.push("done"));
    await sleep();
    expect(events).toEqual(["stop", "stop"]);

    task.resolve();
    await Promise.all([done, result]);
    expect(events).toEqual(["stop", "stop", "task", "done"]);
  });

  it("waits for running tasks when the schedule runner is disabled", async () => {
    virtualTasks.scheduleRunner = false;
    const task = deferred();
    runTaskMock.mockImplementationOnce(() => task.promise);
    const { runTask, shutdown } = await setup();

    const result = runTask("test");
    let isDone = false;
    const done = shutdown().then(() => (isDone = true));
    await sleep();
    expect(isDone).toBe(false);

    task.resolve();
    await Promise.all([done, result]);
  });

  it("waits for tasks started while waiting", async () => {
    const [first, second] = [deferred(), deferred()];
    runTaskMock
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const { runTask, shutdown } = await setup();

    runTask("test");
    await vi.waitFor(() => expect(runTaskMock).toHaveBeenCalledTimes(1));
    let isDone = false;
    const done = shutdown().then(() => (isDone = true));

    runTask("other");
    await vi.waitFor(() => expect(runTaskMock).toHaveBeenCalledTimes(2));
    first.resolve();
    await sleep();
    expect(isDone).toBe(false);

    second.resolve();
    await done;
  });

  it("waits for tasks that are still loading", async () => {
    const loaded = deferred();
    const resolve = virtualTasks.tasks.test.resolve;
    virtualTasks.tasks.test.resolve = () => loaded.promise.then(resolve);
    const { runTask, shutdown } = await setup();

    try {
      const result = runTask("test");
      let isDone = false;
      const done = shutdown().then(() => (isDone = true));
      await sleep();
      expect(isDone).toBe(false);

      loaded.resolve();
      await Promise.all([done, result]);
      expect(runTaskMock).toHaveBeenCalledOnce();
    } finally {
      virtualTasks.tasks.test.resolve = resolve;
    }
  });

  it("stops waiting and reports running tasks when aborted", async () => {
    runTaskMock.mockImplementationOnce(() => new Promise(() => {}));
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { runTask, shutdown, abort } = await setup();

    runTask("test");
    await vi.waitFor(() => expect(runTaskMock).toHaveBeenCalled());
    shutdown();
    await sleep();
    expect(consoleWarn).not.toHaveBeenCalled();

    abort();
    expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining("`test`"));
  });
});

describe("runCronTasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runTaskMock.mockReset();
    virtualTasks.scheduledTasks = [
      { cron: "0 0 * * *", tasks: ["a", "b"] },
      { cron: "0 1 * * *", tasks: ["a", "c", "b"] },
      { cron: "0 2 * * *", tasks: ["a"] },
      { cron: "0 3 * * *", tasks: ["b"] },
    ];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns results in task order when all tasks succeed", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = { payload: { scheduledTime: 123 }, context: { waitUntil: vi.fn() } };
    runTaskMock.mockImplementation(async (event: any) => ({ result: `result:${event.name}` }));

    await expect(runCronTasks("0 0 * * *", ctx)).resolves.toEqual([
      { result: "result:a" },
      { result: "result:b" },
    ]);
    expect(consoleError).not.toHaveBeenCalled();
    expect(runTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "a", payload: ctx.payload, context: ctx.context })
    );
  });

  it("waits for the other tasks before rethrowing a single failure", async () => {
    const errorA = new Error("task a failed");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let finishB!: (value: { result: string }) => void;
    const bFinished = new Promise<{ result: string }>((resolve) => {
      finishB = resolve;
    });
    runTaskMock.mockImplementation((event: any) => {
      if (event.name === "a") {
        return Promise.reject(errorA);
      }
      return bFinished;
    });

    let settled = false;
    const outcomePromise = runCronTasks("0 0 * * *", {}).then(
      (value) => {
        settled = true;
        return { status: "fulfilled" as const, value };
      },
      (error) => {
        settled = true;
        return { status: "rejected" as const, error };
      }
    );

    await vi.waitFor(() => expect(runTaskMock).toHaveBeenCalledTimes(2));
    await sleep();
    const settledBeforeB = settled;
    finishB({ result: "b done" });
    const outcome = await outcomePromise;

    expect(settledBeforeB).toBe(false);
    expect(outcome.status).toBe("rejected");
    expect(outcome.status === "rejected" && outcome.error).toBe(errorA);
    expect(consoleError).toHaveBeenCalledWith('Error while running scheduled task "a"', errorA);
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("waits for all tasks and throws AggregateError when multiple tasks fail", async () => {
    const errorA = new Error("task a failed");
    const errorC = new Error("task c failed");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      let finishB!: (value: { result: string }) => void;
      const bFinished = new Promise<{ result: string }>((resolve) => {
        finishB = resolve;
      });
      runTaskMock.mockImplementation((event: any) => {
        if (event.name === "a") {
          return Promise.reject(errorA);
        }
        if (event.name === "c") {
          return Promise.reject(errorC);
        }
        return bFinished;
      });

      let settled = false;
      const outcomePromise = runCronTasks("0 1 * * *", {}).then(
        (value) => {
          settled = true;
          return { status: "fulfilled" as const, value };
        },
        (error) => {
          settled = true;
          return { status: "rejected" as const, error };
        }
      );

      await vi.waitFor(() => expect(runTaskMock).toHaveBeenCalledTimes(3));
      await sleep();
      const settledBeforeB = settled;
      finishB({ result: "b done" });
      const outcome = await outcomePromise;
      await sleep();

      expect(settledBeforeB).toBe(false);
      expect(outcome.status).toBe("rejected");
      const error = outcome.status === "rejected" ? outcome.error : undefined;
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors).toEqual([errorA, errorC]);
      expect((error as AggregateError).message).toBe("Error while running scheduled tasks: a, c");
      expect(consoleError).toHaveBeenCalledWith('Error while running scheduled task "a"', errorA);
      expect(consoleError).toHaveBeenCalledWith('Error while running scheduled task "c"', errorC);
      expect(consoleError).toHaveBeenCalledTimes(2);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("supports a single successful task", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    runTaskMock.mockResolvedValue({ result: "single" });

    await expect(runCronTasks("0 3 * * *", {})).resolves.toEqual([{ result: "single" }]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("rethrows the original error for a single failing task", async () => {
    const errorA = new Error("single task failed");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    runTaskMock.mockRejectedValue(errorA);

    await expect(runCronTasks("0 2 * * *", {})).rejects.toBe(errorA);
    expect(consoleError).toHaveBeenCalledWith('Error while running scheduled task "a"', errorA);
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("returns an empty array when no tasks match the cron expression", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(runCronTasks("0 9 * * *", {})).resolves.toEqual([]);
    expect(runTaskMock).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe("#nitro/virtual/tasks", () => {
  const render = (options: Record<string, unknown>) =>
    tasksTemplate({
      options: {
        tasks: { test: {} },
        scheduledTasks: { "* * * * *": "test" },
        scheduler: {},
        ...options,
      },
    } as any).template();

  it("keeps the scheduled tasks when the scheduler runner is disabled", () => {
    expect(render({})).toContain("export const scheduleRunner = true;");
    const code = render({ scheduler: { runner: false } });
    expect(code).toContain("export const scheduleRunner = false;");
    expect(code).toContain(
      `export const scheduledTasks = [{"cron":"* * * * *","tasks":["test"]}];`
    );
  });
});

function getHook(name: string): ((...args: any[]) => any) | undefined {
  return closeHookMock.mock.calls.find((call) => call[0] === name)?.[1];
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function sleep(ms = 10) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
