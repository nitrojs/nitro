import { describe, expect, it, vi } from "vitest";
import { HTTPError } from "h3";

const { runHello } = vi.hoisted(() => ({
  runHello: vi.fn(),
}));

vi.mock("#nitro/virtual/tasks", () => ({
  scheduledTasks: false,
  scheduleRunner: false,
  tasks: {
    hello: {
      meta: { description: "Say hello" },
      resolve: async () => ({
        run: runHello,
      }),
    },
    unimplemented: {
      meta: { description: "Not implemented" },
      resolve: undefined,
    },
  },
}));

vi.mock("../../src/runtime/internal/app.ts", () => ({
  useNitroApp: () => ({ ready: Promise.resolve() }),
  useNitroHooks: () => ({ hook: () => () => {} }),
}));

const { runTask } = await import("../../src/runtime/internal/task.ts");

describe("runTask", () => {
  it.each(["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"])(
    "rejects inherited Object.prototype key %s with 404",
    async (name) => {
      await expect(runTask(name)).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof HTTPError &&
          error.status === 404 &&
          error.message === `Task \`${name}\` is not available!`
      );
    }
  );

  it("rejects unknown task names with 404", async () => {
    await expect(runTask("missing")).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HTTPError &&
        error.status === 404 &&
        error.message === "Task `missing` is not available!"
    );
  });

  it("rejects unimplemented tasks with 501", async () => {
    await expect(runTask("unimplemented")).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HTTPError &&
        error.status === 501 &&
        error.message === "Task `unimplemented` is not implemented!"
    );
  });

  it("runs a valid task, deduplicates concurrent calls, and cleans up afterwards", async () => {
    let finish!: (value: { result: string }) => void;
    runHello
      .mockImplementationOnce(
        () =>
          new Promise<{ result: string }>((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValueOnce({ result: "second" });

    const first = runTask("hello", { payload: { n: 1 } });
    const dup = runTask("hello", { payload: { n: 2 } });
    expect(dup).toStrictEqual(first);

    await vi.waitFor(() => {
      expect(runHello).toHaveBeenCalledTimes(1);
    });
    finish({ result: "first" });
    await expect(first).resolves.toEqual({ result: "first" });
    await expect(dup).resolves.toEqual({ result: "first" });
    expect(runHello).toHaveBeenCalledTimes(1);

    await expect(runTask("hello")).resolves.toEqual({ result: "second" });
    expect(runHello).toHaveBeenCalledTimes(2);
  });
});
