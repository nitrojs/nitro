import { defineTask } from "nitro/task";

export default defineTask({
  run({ payload }) {
    ((globalThis as any).__ticks__ ??= []).push(Math.floor(Number(payload.scheduledTime) / 1000));
    return { result: "ok" };
  },
});
