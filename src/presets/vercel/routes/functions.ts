import type { Nitro } from "nitro/types";
import { withLeadingSlash } from "ufo";
import { sortRoutes } from "../../_utils/routes.ts";
import { FALLBACK_ROUTE, normalizeRouteDest } from "../_utils.ts";
import { getFunctionRules } from "../functions.ts";
import { ISR_SUFFIX } from "../isr.ts";
import type { ObservabilityRoute } from "../observability.ts";
import { ISR_URL_PARAM } from "../runtime/isr.ts";
import type { RouteContext } from "./context.ts";

export function getISRRoutes(ctx: RouteContext) {
  const { rules, routeSrc } = ctx;
  return rules
    .filter(([_, value]) => value.isr !== undefined)
    .map(([key, value]) => {
      const src = `^(?<${ISR_URL_PARAM}>${routeSrc(key).source.slice(1, -1)})$`;
      if (value.isr === false) {
        // We need to write a rule to avoid route being shadowed by another cache rule elsewhere
        return {
          src,
          dest: FALLBACK_ROUTE,
        };
      }
      return {
        src,
        dest: withLeadingSlash(
          normalizeRouteDest(key) + ISR_SUFFIX + `?${ISR_URL_PARAM}=$${ISR_URL_PARAM}`
        ),
      };
    });
}

export function getFunctionRuleRoutes(nitro: Nitro, ctx: RouteContext) {
  const functionRules = getFunctionRules(nitro);
  return functionRules
    ? sortRoutes(Object.keys(functionRules)).map((pattern) => ({
        src: ctx.routeSrc(pattern).source,
        dest: withLeadingSlash(normalizeRouteDest(pattern)),
      }))
    : [];
}

export function getObservabilityFunctionRoutes(
  o11Routes: ObservabilityRoute[] | undefined,
  ctx: RouteContext
) {
  return (o11Routes || []).map((route) => ({
    src: ctx.routeSrc(route.route).source,
    dest: withLeadingSlash(route.dest),
  }));
}

export function getFallbackRoutes(nitro: Nitro) {
  // If we are using an ISR function as a fallback
  // then we do not need to output the below fallback route as well
  return nitro.options.routeRules["/**"]?.isr
    ? []
    : [
        {
          src: "/(.*)",
          dest: FALLBACK_ROUTE,
        },
      ];
}
