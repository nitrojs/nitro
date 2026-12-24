import type { NormalizedRouteRules } from "nitro/types";
import { compareRoutes } from "rou3";
import { HTTP_METHODS, parseRouteKey } from "../_utils/routes.ts";

/** Requests that a `headers` rule applies to, without those of the `excluded` paths. */
export interface HeaderScope {
  methods?: string[];
  excluded: RegExp[];
}

/**
 * Requests that get the `headers` of the rule `key`, without the paths where a
 * `headers: false` rule resets them. A reset for only some of the methods of the
 * rule splits it by method.
 *
 * Paths of a reset that overlaps the rule without being nested in it are left out
 * too, as headers set by a route (such as a public `cache-control`) cannot be taken
 * back. Where h3 applies the rule there, only responses of the server function get
 * the headers, not static files and CDN rewrites or redirects.
 */
export function getHeaderScopes(
  key: string,
  rules: [string, NormalizedRouteRules][],
  routeSrc: (route: string) => RegExp
): HeaderScope[] {
  const rule = parseRouteKey(key);
  const keys = rules.map(([path]) => path);
  const resets = rules
    .filter(([_, routeRules]) => routeRules.headers === false)
    .map(([path]) => ({ ...parseRouteKey(path), key: path }))
    .filter((reset) => {
      if (reset.methods && rule.methods?.every((method) => !reset.methods!.includes(method))) {
        return false;
      }
      if (reset.path === rule.path) {
        // Same path: sorted by the precedence of their methods
        return keys.indexOf(reset.key) < keys.indexOf(key);
      }
      const comparison = compareRoutes(rule.path, reset.path);
      return comparison !== "disjoint" && comparison !== "subset";
    });

  const scopes = new Map<string, HeaderScope>();
  const isSplit = resets.some(
    ({ methods }) => methods && !rule.methods?.every((method) => methods.includes(method))
  );
  const methodGroups = isSplit
    ? (rule.methods || [...HTTP_METHODS]).map((method) => [method])
    : [rule.methods];
  for (const methods of methodGroups) {
    const applied = resets.filter(
      (reset) => !reset.methods || methods?.every((method) => reset.methods!.includes(method))
    );
    if (applied.some((reset) => reset.path === rule.path)) {
      continue;
    }
    const id = applied.map((reset) => reset.key).join("\n");
    const scope = scopes.get(id);
    if (scope) {
      scope.methods!.push(...methods!);
    } else {
      scopes.set(id, { methods, excluded: applied.map((reset) => routeSrc(reset.path)) });
    }
  }
  return [...scopes.values()];
}
