import type { NormalizedRouteRules } from "nitro/types";
import { compareRoutes } from "rou3";
import { joinURL } from "ufo";
import { escapeRegExp } from "../../utils/regex.ts";
import { parseRouteKey } from "../_utils/routes.ts";

const TRAILING_CATCH_ALL_RE = /\/\*\*(?::[^/]+)?$/;

const ROUTE_SPECIAL_CHARS_RE = /[*:?+(){}]/;

/** Paths of a rule that the runtime does not redirect or proxy, as `src` matches them. */
export type OptOut = ReturnType<typeof parseRouteKey> & {
  key: string;
  src: RegExp;
  atTarget?: true;
};

/**
 * Every opted out path of the (sorted) route rules from `rule` (`redirect` or
 * `proxy`), see {@link getOptOutPaths}.
 */
export function getOptOuts(
  rules: [string, NormalizedRouteRules][],
  opts: { rule: "redirect" | "proxy"; baseURL: string; routeSrc: (route: string) => RegExp }
): OptOut[] {
  const { rule, baseURL, routeSrc } = opts;

  // `redirect: false` (or `proxy: false`) paths opt out of broader CDN redirects (or rewrites)
  const optOuts: OptOut[] = rules
    .filter(([_, routeRules]) => routeRules[rule] === false)
    .map(([path]) => {
      const key = parseRouteKey(path);
      return { ...key, key: path, src: routeSrc(key.path) };
    });
  if (rule !== "redirect") {
    return optOuts;
  }
  // So do the paths that a redirect matches at its own target, which the runtime
  // does not redirect
  for (const [path, routeRules] of rules) {
    const key = parseRouteKey(path);
    const target =
      routeRules.redirect && atTargetSrc(routeRules.redirect.to, joinURL(baseURL, key.path));
    if (target) {
      const src = new RegExp(`^(?=${routeSrc(key.path).source.slice(1, -1)}$)${target}$`);
      optOuts.push({ ...key, key: path, src, atTarget: true });
    }
  }
  return optOuts;
}

/**
 * Opted out paths that keep the CDN redirect (or rewrite) `key` from matching:
 * the paths of more specific `redirect: false` (or `proxy: false`) rules and
 * redirect targets, and of its own target. `undefined` when one opts out only
 * some of the methods of the rule, which a route cannot express, so the rule
 * is left to the server function.
 */
export function getOptOutPaths(key: string, optOuts: OptOut[]): OptOut[] | undefined {
  const redirect = parseRouteKey(key);
  const paths: OptOut[] = [];
  for (const optOut of optOuts) {
    if (optOut.key === key) {
      paths.push(optOut);
      continue;
    }
    const comparison = compareRoutes(redirect.path, optOut.path);
    if (comparison !== "superset" && comparison !== "equal") {
      continue;
    }
    if (!optOut.methods) {
      if (comparison === "superset") {
        paths.push(optOut);
      }
      continue;
    }
    if (redirect.methods?.every((method) => !optOut.methods!.includes(method))) {
      continue;
    }
    if (
      comparison === "superset" &&
      redirect.methods?.every((method) => optOut.methods!.includes(method))
    ) {
      paths.push(optOut);
      continue;
    }
    return undefined;
  }
  return paths;
}

/**
 * Regex source of the paths that h3 treats as already at the target of a
 * redirect from `route`, where it does not redirect: the target path, or for a
 * `**` target, the paths it can resolve to. Targets on another host, `/**`
 * and targets that `route` cannot match have none.
 */
function atTargetSrc(to: string, route: string): string | undefined {
  if (!to.startsWith("/") || to[1] === "/" || to[1] === "\\") {
    return;
  }
  const path = to.replace(/[?#][\s\S]*$/, "");
  const catchAll = TRAILING_CATCH_ALL_RE.test(route);
  // Assume an overlap when the target is not a plain route pattern
  if (
    path.split("/").every((segment) => segment === "**" || !ROUTE_SPECIAL_CHARS_RE.test(segment)) &&
    compareRoutes(route, path) === "disjoint"
  ) {
    return;
  }
  if (path.endsWith("/**") && (to.endsWith("/**") || catchAll)) {
    const prefix = servedPath(path.slice(0, -3));
    return prefix ? `${escapeRegExp(prefix)}(?:/.*)?` : undefined;
  }
  const index = catchAll ? path.indexOf("**") : -1;
  if (index === -1) {
    return escapeRegExp(servedPath(path));
  }
  if (!path.endsWith("/", index)) {
    return;
  }
  const prefix = servedPath(path.slice(0, index));
  const suffix = servedPath("/" + path.slice(path.lastIndexOf("**") + 2)).slice(1);
  return prefix === "/" && !suffix ? undefined : `${escapeRegExp(prefix)}.*${escapeRegExp(suffix)}`;
}

/** A path as a request URL has it, percent-encoded. */
function servedPath(path: string): string {
  return path && new URL(`http://localhost${path}`).pathname;
}

/**
 * Keep the more specific `paths` out of a route regex with a negative lookahead,
 * instead of a route that stops routing before the asset and skew protection routes.
 * Their named groups are made non-capturing, so the `$n` references stay valid.
 */
export function excludePaths(src: RegExp, paths: RegExp[]): string {
  return paths.length > 0 ? `^(?!${pathsSource(paths)})${src.source.slice(1)}` : src.source;
}

/** Restrict a route regex to the more specific `paths`, see {@link excludePaths}. */
export function onlyPaths(src: RegExp, paths: RegExp[]): string {
  return `^(?=${pathsSource(paths)})${src.source.slice(1)}`;
}

function pathsSource(paths: RegExp[]): string {
  const sources = paths.map((path) =>
    path.source.slice(1, -1).replace(/\(\?<(?![=!])[^>]*>/g, "(?:")
  );
  return `(?:${sources.join("|")})$`;
}
