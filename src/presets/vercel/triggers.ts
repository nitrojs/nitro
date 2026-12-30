import type { Nitro } from "nitro/types";
import { Router } from "../../routing.ts";
import { TRIGGER_FUNCTION_ENV, getFunctionRules, hasTriggers } from "./functions.ts";

const TRIGGER_GUARD_ID = "#nitro/virtual/vercel-trigger-guard";

/**
 * Triggered functions are invoked by the platform, so their routes are served from their own
 * function, marked with {@link TRIGGER_FUNCTION_ENV}, and respond `404` in the others.
 */
export function setupTriggerGuards(nitro: Nitro) {
  if (nitro.options.dev) {
    return;
  }
  nitro.options.virtual[TRIGGER_GUARD_ID] = () => {
    const router = new Router<boolean>(nitro.options.baseURL);
    router._update(
      Object.entries(getFunctionRules(nitro) || {}).map(([route, rule]) => ({
        route,
        method: "",
        data: hasTriggers(rule),
      }))
    );
    return /* js */ `
import { defineHandler, HTTPError } from "nitro/h3";
const findFunctionRules = ${router.compileToString({ matchAll: true })};
export default defineHandler((event) => {
  if (
    process.env.${TRIGGER_FUNCTION_ENV} !== "1" &&
    findFunctionRules(event.req.method, event.url.pathname).at(-1)?.data
  ) {
    throw new HTTPError({ status: 404 });
  }
});
`;
  };
  // Also after the `build:config` hooks, for rules added by other `build:before` or `build:config` hooks
  addTriggerGuard(nitro);
  nitro.hooks.hook("build:config", () => addTriggerGuard(nitro));
}

export function assertTriggerGuard(nitro: Nitro) {
  if (!nitro.options.dev && !hasTriggerGuard(nitro) && hasTriggeredRules(nitro)) {
    throw new Error(
      "[vercel] `vercel.functionRules` with triggers were added too late in the build. Add them from the config, a module setup or a `build:before` hook."
    );
  }
}

function addTriggerGuard(nitro: Nitro) {
  if (!hasTriggerGuard(nitro) && hasTriggeredRules(nitro)) {
    nitro.options.handlers.push({ route: "/**", middleware: true, handler: TRIGGER_GUARD_ID });
  }
}

function hasTriggerGuard(nitro: Nitro) {
  return nitro.options.handlers.some((h) => h.handler === TRIGGER_GUARD_ID);
}

function hasTriggeredRules(nitro: Nitro) {
  return Object.values(getFunctionRules(nitro) || {}).some((rule) => hasTriggers(rule));
}
