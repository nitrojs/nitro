import picomatch from "picomatch";
import { isAbsolute, resolve } from "pathe";

// Rollup hook filters (`{ id, code }`), see https://rollupjs.org/plugin-development/#hook-filters

export type Pattern = string | RegExp | readonly (string | RegExp)[];

export type Filter = Pattern | { include?: Pattern; exclude?: Pattern } | undefined;

export function matchFilter(filter: Filter, value: string, code?: boolean): boolean {
  if (!filter) {
    return true;
  }
  if (!code) {
    value = value.replace(/\\/g, "/");
  }
  if (typeof filter === "string" || filter instanceof RegExp || Array.isArray(filter)) {
    return matchPattern(filter as Pattern, value, code);
  }
  const { include, exclude } = filter as { include?: Pattern; exclude?: Pattern };
  if (exclude && matchPattern(exclude, value, code)) {
    return false;
  }
  return include ? matchPattern(include, value, code) : true;
}

// Like Rollup, `id` strings are globs (relative to the working directory) and `code` strings are searched
function matchPattern(pattern: Pattern, value: string, code?: boolean): boolean {
  if (Array.isArray(pattern)) {
    return pattern.some((p) => matchPattern(p, value, code));
  }
  if (pattern instanceof RegExp) {
    pattern.lastIndex = 0;
    return pattern.test(value);
  }
  return code ? value.includes(pattern as string) : globMatcher(pattern as string)(value);
}

const globMatchers = new Map<string, (id: string) => boolean>();

function globMatcher(glob: string) {
  let matcher = globMatchers.get(glob);
  if (!matcher) {
    const pattern = glob.startsWith("**") || isAbsolute(glob) ? glob : resolve(glob);
    matcher = picomatch(pattern.replace(/\\/g, "/"), { dot: true });
    globMatchers.set(glob, matcher);
  }
  return matcher;
}
