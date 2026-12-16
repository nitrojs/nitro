import type { NormalizedRouteRules } from "nitro/types";
import { writeFile } from "../_utils/fs.ts";
import type { PrerenderFunctionConfig } from "./types.ts";
import { ISR_URL_PARAM } from "./runtime/isr.ts";

export const ISR_SUFFIX = "-isr"; // Avoid using . as it can conflict with routing

export async function writePrerenderConfig(
  filename: string,
  isrConfig: NormalizedRouteRules["isr"],
  bypassToken?: string
) {
  const prerenderConfig = resolvePrerenderConfig(isrConfig, bypassToken);
  await writeFile(filename, JSON.stringify(prerenderConfig, null, 2));
}

/** The `.prerender-config.json` of the ISR function of a route rule with `isr`. */
export function resolvePrerenderConfig(
  isrConfig: NormalizedRouteRules["isr"],
  bypassToken?: string
): PrerenderFunctionConfig {
  // Normalize route rule
  if (typeof isrConfig === "number") {
    isrConfig = { expiration: isrConfig };
  } else if (isrConfig === true) {
    isrConfig = { expiration: false };
  } else {
    isrConfig = { ...isrConfig };
  }

  // Generate prerender config
  const prerenderConfig: PrerenderFunctionConfig = {
    expiration: isrConfig.expiration ?? false,
    bypassToken,
    ...isrConfig,
  };

  // Vercel only forwards the query string to the function with `passQuery`.
  // Without it, every `allowQuery` cache entry is rendered without its query
  // params (#4408). Decide on the user's list, before `__isr_route` is added.
  if (prerenderConfig.allowQuery?.length && prerenderConfig.passQuery === undefined) {
    prerenderConfig.passQuery = true;
  }

  if (prerenderConfig.allowQuery && !prerenderConfig.allowQuery.includes(ISR_URL_PARAM)) {
    prerenderConfig.allowQuery = [...prerenderConfig.allowQuery, ISR_URL_PARAM];
  }

  return prerenderConfig;
}
