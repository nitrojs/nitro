import "#nitro/virtual/polyfills";

import { useNitroApp, useNitroHooks } from "nitro/app";
import { useRuntimeConfig } from "nitro/runtime-config";
import { startScheduleRunner } from "#nitro/runtime/task";
import { trapUnhandledErrors } from "#nitro/runtime/error/hooks";
import { resolveWebsocketHooks } from "#nitro/runtime/app";
import {
  announceWorkerSecret,
  onWorkerMessage,
  verifyTaskRequest,
  verifyWorkerRequest,
  workerForbidden,
} from "#nitro/runtime/dev-worker-secret";
import { tracingSrvxPlugins } from "#nitro/virtual/tracing";
import { serverEntryOptions } from "#nitro/virtual/server-entry";

import type { AppEntry } from "env-runner";

const nitroApp = useNitroApp();
const nitroHooks = useNitroHooks();

trapUnhandledErrors();

// Scheduled tasks
if (import.meta._tasks) {
  startScheduleRunner({});
}

export default {
  ...serverEntryOptions,
  // Only the dev server reaches the app (see `dev-worker-secret.ts`)
  fetch: async (req) => {
    const verified =
      verifyWorkerRequest(req) ??
      (await verifyTaskRequest(req, { baseURL: useRuntimeConfig().app?.baseURL }));
    return verified ? nitroApp.fetch(verified) : workerForbidden();
  },
  plugins: [...tracingSrvxPlugins],
  websocket: import.meta._websocket
    ? ({
        resolve: (req: Request) => {
          const verified = verifyWorkerRequest(req);
          return verified ? resolveWebsocketHooks(verified) : { upgrade: () => workerForbidden() };
        },
      } as AppEntry["websocket"])
    : undefined,
  ipc: {
    onOpen: ({ sendMessage }) => announceWorkerSecret(sendMessage),
    onMessage: onWorkerMessage,
    onClose: () => nitroHooks.callHook("close"),
  },
} satisfies AppEntry;
