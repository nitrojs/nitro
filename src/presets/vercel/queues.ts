import type { Nitro } from "nitro/types";
import { presetsDir } from "#nitro/meta";
import { join } from "pathe";
import { importDep } from "../../utils/dep.ts";
import type { VercelFunctionTrigger } from "./types.ts";

/**
 * Serves the queue consumer handler and attaches the `vercel.queues` triggers to its
 * function through `vercel.functionRules`.
 */
export async function setupVercelQueues(nitro: Nitro) {
  const queues = nitro.options.vercel?.queues;
  if (!queues?.triggers?.length) {
    return;
  }

  await importDep({
    id: "@vercel/queue",
    dir: nitro.options.rootDir,
    deps: nitro.options.deps,
  });

  const handlerRoute = queues.handlerRoute || "/_vercel/queues/consumer";

  nitro.options.handlers.push({
    route: handlerRoute,
    lazy: true,
    handler: join(presetsDir, "vercel/runtime/queue-handler"),
  });

  const queueTriggers: VercelFunctionTrigger[] = queues.triggers.map(({ topic, ...opts }) => ({
    type: "queue/v2beta",
    topic,
    ...opts,
  }));
  nitro.options.vercel ??= {};
  nitro.options.vercel.functionRules ??= {};
  const existingRule = nitro.options.vercel.functionRules[handlerRoute];
  nitro.options.vercel.functionRules[handlerRoute] = {
    ...existingRule,
    experimentalTriggers: [...(existingRule?.experimentalTriggers || []), ...queueTriggers],
  };
}
