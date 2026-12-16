import type { NormalizedRouteRules } from "nitro/types";
import { compareRoutes } from "rou3";
import { joinURL } from "ufo";
import { escapeRegExp } from "../../utils/regex.ts";
import { parseRouteKey } from "../_utils/routes.ts";

const TRAILING_CATCH_ALL_RE = /\/\*\*(?::[^/]+)?$/;

const ROUTE_SPECIAL_CHARS_RE = /[*:?+(){}]/;

// Raw paths that h3 normalizes or rejects before it matches rules, unlike Vercel:
// with a dot segment, or a needless escape (`%6D` for `m`)
const DOT_SEGMENT_SRC = String.raw`\/\.\.?(?:\/|$)`;
const NEEDLESS_ESCAPE_SRC =
  "%(?:2[146-9A-Ea-e]|3[0-9ABDabd]|4[0-9A-Fa-f]|5[0-9ABDFabdf]|6[1-9A-Fa-f]|7[0-9ACEace])";
// Only the escapes of letters, digits and `-._~`, which clients do not produce
const UNRESERVED_ESCAPE_SRC = "%(?:2[DEde]|3[0-9]|4[1-9A-Fa-f]|5[0-9AFaf]|6[1-9A-Fa-f]|7[0-9AEae])";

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
 * redirect targets, and of its own target.
 *
 * `undefined` when a route cannot tell where an opt-out applies, so the rule is
 * left to the server function: when it opts out only some of the methods of the
 * rule, or overlaps the rule without being nested in it, where h3 applies the
 * one that comes last in the order of its router. Without a server function
 * (`isStatic`), these `false` paths are kept out of the rule for every method.
 */
export function getOptOutPaths(
  key: string,
  optOuts: OptOut[],
  opts: { isStatic?: boolean } = {}
): OptOut[] | undefined {
  const rule = parseRouteKey(key);
  const paths: OptOut[] = [];
  for (const optOut of optOuts) {
    if (optOut.key === key) {
      paths.push(optOut);
      continue;
    }
    if (optOut.methods && rule.methods?.every((method) => !optOut.methods!.includes(method))) {
      continue;
    }
    const comparison = compareRoutes(rule.path, optOut.path);
    if (
      comparison === "disjoint" ||
      comparison === "subset" ||
      // Paths at the target of another redirect only count where it is nested
      (optOut.atTarget && (comparison === "partial" || (comparison === "equal" && !optOut.methods)))
    ) {
      continue;
    }
    // h3 applies a method-scoped rule over a `false` of the same path for every method
    if (rule.methods && !optOut.methods && optOut.path === rule.path) {
      continue;
    }
    const allMethods =
      !optOut.methods || !!rule.methods?.every((method) => optOut.methods!.includes(method));
    if ((allMethods && comparison === "superset") || (opts.isStatic && !optOut.atTarget)) {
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
 *
 * With a `false` rule, raw paths that h3 could read as an opted out path are kept
 * out too, for the server function to match. Without one (`isStatic`), they are not
 * served, so escapes that clients do produce (`%40`) are let through.
 */
export function excludePaths(
  src: RegExp,
  optOuts: OptOut[],
  opts: { isStatic?: boolean } = {}
): string {
  if (optOuts.length === 0) {
    return src.source;
  }
  const escapes = opts.isStatic ? UNRESERVED_ESCAPE_SRC : NEEDLESS_ESCAPE_SRC;
  const rawPaths = optOuts.some((optOut) => !optOut.atTarget)
    ? `(?!.*(?:${escapes}|${DOT_SEGMENT_SRC}))`
    : "";
  return `^${rawPaths}(?!${pathsSource(optOuts)})${src.source.slice(1)}`;
}

/** Restrict a route regex to the more specific `paths`, see {@link excludePaths}. */
export function onlyPaths(src: RegExp, optOuts: OptOut[]): string {
  return `^(?=${pathsSource(optOuts)})${src.source.slice(1)}`;
}

function pathsSource(optOuts: OptOut[]): string {
  const sources = optOuts.map((optOut) =>
    optOut.src.source.slice(1, -1).replace(/\(\?<(?![=!])[^>]*>/g, "(?:")
  );
  return `(?:${sources.join("|")})$`;
}
