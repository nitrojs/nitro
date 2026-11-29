import { HookableCore } from "hookable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const virtualState = {
  scheduledTasks: [{ cron: "* * * * *", tasks: ["tick"] }] as
    | false
    | Array<{ cron: string; tasks: string[] }>,
  scheduleRunner: true,
  tasks: {} as Record<
    string,
    {
      meta: { description: string };
      resolve: (() => Promise<{ run: () => unknown }>) | undefined;
    }
  >,
};

let hooks: HookableCore;
let readyPromise: Promise<void> = Promise.resolve();
const runSpies: string[] = [];

vi.mock("../../src/runtime/internal/app.ts", () => ({
  useNitroApp: () => ({ ready: readyPromise }),
  useNitroHooks: () => hooks,
}));

vi.mock("#nitro/virtual/tasks", () => ({
  get scheduledTasks() {
    return virtualState.scheduledTasks;
  },
  get scheduleRunner() {
    return virtualState.scheduleRunner;
  },
  get tasks() {
    return virtualState.tasks;
  },
}));

describe("startScheduleRunner reloads", () => {
  beforeEach(() => {
    hooks = new HookableCore();
    readyPromise = Promise.resolve();
    runSpies.length = 0;
    virtualState.scheduleRunner = true;
    virtualState.scheduledTasks = [{ cron: "* * * * *", tasks: ["tick"] }];
    virtualState.tasks = {
      tick: {
        meta: { description: "tick task" },
        resolve: async () => ({
          run: () => {
            runSpies.push("v1");
            return { result: "v1" };
          },
        }),
      },
    };
    vi.stubEnv("TEST", "");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-01-01T00:00:00.000Z"));
  });

  afterEach(async () => {
    await hooks.callHook("close");
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("stops previous cron jobs across module reloads in the same runtime", async () => {
    const mod1 = await import("../../src/runtime/internal/task.ts");
    mod1.startScheduleRunner({});

    vi.resetModules();
    virtualState.tasks = {
      tick: {
        meta: { description: "tick task v2" },
        resolve: async () => ({
          run: () => {
            runSpies.push("v2");
            return { result: "v2" };
          },
        }),
      },
    };

    const mod2 = await import("../../src/runtime/internal/task.ts");
    mod2.startScheduleRunner({});

    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpies).toEqual(["v2"]);
  });

  it("stops previous cron jobs and unhooks listeners when called multiple times in the same module", async () => {
    const closeCalls: string[] = [];
    const { startScheduleRunner } = await import("../../src/runtime/internal/task.ts");

    startScheduleRunner({});
    startScheduleRunner({});
    startScheduleRunner({});

    hooks.hook("close", () => {
      closeCalls.push("user-close");
    });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpies).toEqual(["v1"]);

    await hooks.callHook("close");
    expect(closeCalls).toEqual(["user-close"]);

    runSpies.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpies).toEqual([]);
  });

  it("stops previous cron jobs when scheduledTasks or scheduleRunner is disabled on reload", async () => {
    const mod1 = await import("../../src/runtime/internal/task.ts");
    mod1.startScheduleRunner({});

    vi.resetModules();
    virtualState.scheduledTasks = false;
    const mod2 = await import("../../src/runtime/internal/task.ts");
    mod2.startScheduleRunner({});

    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpies).toEqual([]);

    vi.resetModules();
    virtualState.scheduledTasks = [{ cron: "* * * * *", tasks: ["tick"] }];
    const mod3 = await import("../../src/runtime/internal/task.ts");
    mod3.startScheduleRunner({});

    vi.resetModules();
    virtualState.scheduleRunner = false;
    const mod4 = await import("../../src/runtime/internal/task.ts");
    mod4.startScheduleRunner({});

    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpies).toEqual([]);
  });

  it("does not stack close or shutdown hooks when nitro hooks instance is reused across reloads", async () => {
    let registerCalls = 0;
    const realHook = hooks.hook.bind(hooks);
    const activeUnhooks = new Set<() => void>();
    hooks.hook = ((name: any, fn: any) => {
      registerCalls++;
      const unhook = realHook(name, fn);
      activeUnhooks.add(unhook);
      return () => {
        activeUnhooks.delete(unhook);
        unhook();
      };
    }) as typeof hooks.hook;

    const mod1 = await import("../../src/runtime/internal/task.ts");
    mod1.startScheduleRunner({});
    const initialActive = activeUnhooks.size;

    vi.resetModules();
    const mod2 = await import("../../src/runtime/internal/task.ts");
    mod2.startScheduleRunner({});

    vi.resetModules();
    const mod3 = await import("../../src/runtime/internal/task.ts");
    mod3.startScheduleRunner({});

    expect(registerCalls).toBeGreaterThan(initialActive);
    expect(activeUnhooks.size).toBe(initialActive);
  });

  it("does not dispatch tasks if superseded by reload or closed while awaiting app readiness", async () => {
    let resolveReady1!: () => void;
    readyPromise = new Promise<void>((resolve) => {
      resolveReady1 = resolve;
    });

    const mod1 = await import("../../src/runtime/internal/task.ts");
    mod1.startScheduleRunner({});

    // Trigger mod1 cron callback so it waits on useNitroApp().ready
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpies).toEqual([]);

    // Reload with a new runner before old readiness finishes
    vi.resetModules();
    readyPromise = Promise.resolve();
    virtualState.tasks = {
      tick: {
        meta: { description: "tick task v2" },
        resolve: async () => ({
          run: () => {
            runSpies.push("v2");
            return { result: "v2" };
          },
        }),
      },
    };
    const mod2 = await import("../../src/runtime/internal/task.ts");
    mod2.startScheduleRunner({});

    resolveReady1();
    await vi.advanceTimersByTimeAsync(0);
    expect(runSpies).toEqual([]);

    // Also verify close while awaiting readiness drops in-flight cron dispatch
    let resolveReady2!: () => void;
    readyPromise = new Promise<void>((resolve) => {
      resolveReady2 = resolve;
    });
    vi.resetModules();
    const mod3 = await import("../../src/runtime/internal/task.ts");
    mod3.startScheduleRunner({});
    await vi.advanceTimersByTimeAsync(60_000);

    await hooks.callHook("close");
    resolveReady2();
    await vi.advanceTimersByTimeAsync(0);
    expect(runSpies).toEqual([]);
  });
});
