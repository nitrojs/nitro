export const ISR_URL_PARAM = "__isr_route";

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const ENCODED_LEADING_SLASH_RE = /^\/%(?:2f|5c)/i;
const DOT_SEGMENT_RE = /^(?:\.|%2e){1,2}$/i;
// Match h3's `NEEDLESS_ESCAPE_SRC` so `getRouteRules("", isrURL[0])` evaluates
// the exact same canonical pathname that `H3Event` dispatches.
const NEEDLESS_ESCAPE_SRC = String.raw`%(?:2[146-9A-E]|3[0-9ABD]|4[0-9A-F]|5[0-9ABDF]|6[1-9A-F]|7[0-9ACE])`;
const NEEDLESS_ESCAPE_RE = new RegExp(NEEDLESS_ESCAPE_SRC, "i");
const NEEDLESS_ESCAPE_RE_G = new RegExp(NEEDLESS_ESCAPE_SRC, "gi");
const DUMMY_ORIGIN = "http://nitro.invalid";

function hasDotSegment(path: string): boolean {
  return path.split("/").some((segment) => DOT_SEGMENT_RE.test(segment));
}

function normalizeInternalPath(path: string): string | undefined {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.endsWith(" ") ||
    path.includes("\\") ||
    path.includes("?") ||
    path.includes("#") ||
    CONTROL_CHARS_RE.test(path) ||
    ENCODED_LEADING_SLASH_RE.test(path) ||
    hasDotSegment(path)
  ) {
    return;
  }

  try {
    const url = new URL(path, DUMMY_ORIGIN);
    if (url.origin !== DUMMY_ORIGIN || url.search || url.hash) {
      return;
    }
    const canonical = url.pathname.replace(NEEDLESS_ESCAPE_RE_G, (match) =>
      String.fromCharCode(Number.parseInt(match.slice(1), 16))
    );
    if (
      canonical.startsWith("//") ||
      ENCODED_LEADING_SLASH_RE.test(canonical) ||
      hasDotSegment(canonical) ||
      NEEDLESS_ESCAPE_RE.test(canonical)
    ) {
      return;
    }
    return canonical;
  } catch {
    return;
  }
}

export function isrRouteRewrite(
  reqUrl: string,
  xNowRouteMatches: string | null
): [pathname: string, search: string] | undefined {
  const queryIndex = reqUrl.indexOf("?");
  const reqParams =
    queryIndex === -1 ? new URLSearchParams() : new URLSearchParams(reqUrl.slice(queryIndex + 1));

  // The ISR routing param is carried by `x-now-route-matches` when Vercel
  // rewrites via the route regex, and by the request URL otherwise. The header
  // is an undocumented contract that has changed shape before (#4446), so fall
  // back to the request URL when the header arrives without the param: the
  // rewrite writes the identical value into both carriers.
  // `URLSearchParams` already percent-decodes the value once; decoding again
  // would over-decode encoded slugs and throw `URIError` on a literal `%`.
  const rawIsrURL =
    (xNowRouteMatches ? new URLSearchParams(xNowRouteMatches).get(ISR_URL_PARAM) : null) ??
    reqParams.get(ISR_URL_PARAM);
  const isrURL = rawIsrURL ? normalizeInternalPath(rawIsrURL) : undefined;
  if (!isrURL) return;

  // Preserve `allowQuery` params, which Vercel forwards onto the rewritten
  // request URL. `x-now-route-matches` is intentionally not merged in: it
  // carries the route regex capture groups (named like `slug`, numeric like
  // `0`), not user query, and merging them would pollute the render and the
  // shared ISR cache entry.
  reqParams.delete(ISR_URL_PARAM);
  return [isrURL, reqParams.toString()];
}
