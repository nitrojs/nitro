import type { Server } from "srvx";
import type { DevAccess } from "./access/guard.ts";
import { serve } from "srvx";
import { TOKEN_HEADER } from "./access/_request.ts";
import { normalizePath } from "./access/_rules.ts";

const TASKS_RE = /^\/_nitro\/tasks(?:\/|$)/i;

/**
 * Listen on the loopback interface for `nitro task` when the dev server does not listen itself
 * (embedded in another server, see `src/task.ts`). It only answers the task routes, with the
 * short-lived local token of `nitro task` (which takes write access to the project), and passes
 * requests on to `fetch` (the dev server, with its access guard).
 */
export function listenTasks(
  access: DevAccess,
  fetch: (req: Request) => Response | Promise<Response>
): Server {
  return serve({
    hostname: "127.0.0.1",
    port: 0,
    silent: true,
    gracefulShutdown: false,
    fetch: async (req) => {
      const token = req.headers.get(TOKEN_HEADER);
      const allowed =
        !!token &&
        TASKS_RE.test(normalizePath(req.url, access.nitro.options.baseURL)) &&
        !!(await access.state.grants.find("local", token));
      return allowed ? fetch(req) : new Response("Forbidden", { status: 403 });
    },
  });
}
