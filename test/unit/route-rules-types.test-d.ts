import type { ServerRequestContext } from "srvx";
import { getRouteRules } from "nitro/app";

const { routeRules, matchedRules } = getRouteRules("GET", "/");
declare const context: ServerRequestContext;

export const route: string | undefined = matchedRules.proxy?.route;
export const header: string | undefined = context.routeRules?.headers?.["x-test"];

// @ts-expect-error matched rules are read-only
matchedRules.headers = undefined;
// @ts-expect-error matched rule entries are read-only
matchedRules.headers!.route = "/";
// @ts-expect-error matched rule options are read-only
matchedRules.headers!.options["x-test"] = "test";
// @ts-expect-error merged options are read-only
routeRules.headers!["x-test"] = "test";
// @ts-expect-error context matched rules are read-only
context.matchedRules!.headers!.route = "/";
// @ts-expect-error context rules are read-only
context.routeRules!.headers!["x-test"] = "test";
