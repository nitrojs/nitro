import { HTTPError, defineHandler, type EventHandler, type H3Event } from "h3";
import { runTask } from "../task.ts";

import { scheduledTasks, tasks } from "#nitro/virtual/tasks";

const taskHandler = async (event: H3Event, name: string) => {
  const body = (await event.req.json().catch(() => ({}))) as Record<string, unknown>;
  const payload = {
    ...Object.fromEntries(event.url.searchParams.entries()),
    ...((body.payload as Record<string, unknown>) ?? body),
  };
  return await runTask(name, {
    context: {
      waitUntil: event.req.waitUntil,
      ...(event.req.runtime?.cloudflare && { cloudflare: event.req.runtime.cloudflare }),
    },
    payload,
  });
};

const listTasks = async () => {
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
};

// Mounted at `<baseURL>/_nitro/tasks/**`: matched on the path after it
const handler: EventHandler = defineHandler((event) => {
  const { pathname } = event.url;
  const rest = pathname.slice(pathname.indexOf("/_nitro/tasks") + "/_nitro/tasks".length);
  const name = rest.replace(/^\/|\/$/g, "");
  if (!name) {
    if (event.req.method !== "GET" && event.req.method !== "HEAD") {
      throw new HTTPError({ status: 405, headers: { allow: "GET, HEAD" } });
    }
    return listTasks();
  }
  if (name.includes("/")) {
    throw new HTTPError({ status: 404 });
  }
  // Tasks run with `POST` only (not by a link or an image of another site)
  if (event.req.method !== "POST") {
    throw new HTTPError({ status: 405, headers: { allow: "POST" } });
  }
  let taskName: string;
  try {
    taskName = decodeURIComponent(name);
  } catch {
    throw new HTTPError({ status: 400 });
  }
  return taskHandler(event, taskName);
});

export default handler;
