import { H3, type H3Event } from "h3";
import { runTask } from "../task.ts";

import { scheduledTasks, tasks } from "#nitro/virtual/tasks";

const taskHandler = async (event: H3Event) => {
  const name = event.context.params?.name;
  const body = (await event.req.json().catch(() => ({}))) as Record<string, unknown>;
  const payload = {
    ...Object.fromEntries(event.url.searchParams.entries()),
    ...((body.payload as Record<string, unknown>) ?? body),
  };
  return await runTask(name!, {
    context: {
      waitUntil: event.req.waitUntil,
      ...(event.req.runtime?.cloudflare && { cloudflare: event.req.runtime.cloudflare }),
    },
    payload,
  });
};

const app: H3 = new H3()
  .get("/_nitro/tasks", async () => {
    const _tasks = await Promise.all(
      Object.entries(tasks).map(async ([name, task]) => {
        const _task = await task.resolve?.();
        return [name, { description: _task?.meta?.description }];
      })
    );
    return {
      tasks: Object.fromEntries(_tasks),
      scheduledTasks,
    };
  })
  // Tasks run with `POST` only (not by a link or an image of another site)
  .post("/_nitro/tasks/:name", taskHandler);

export default app;
