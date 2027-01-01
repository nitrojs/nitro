import { colors } from "consola/utils";
import type { PrerenderRoute } from "nitro/types";
import { routeToRegExp } from "rou3";
import { parseURL, withoutBase } from "ufo";
import { parse as parseHTML, walk } from "ultrahtml";

const allowedExtensions = new Set(["", ".json"]);

const linkParents = new Map<string, Set<string>>();

const MAX_LINK_PARENTS = 5;

const HTML_ENTITIES = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&apos;": "'",
  "&quot;": '"',
} as Record<string, string>;

function escapeHtml(text: string) {
  return text.replace(/&(lt|gt|amp|apos|quot);/g, (ch) => HTML_ENTITIES[ch] || ch);
}

export async function extractLinks(
  html: string,
  from: string,
  res: Response,
  crawlLinks: boolean,
  baseURL = "/"
) {
  const links: string[] = [];
  const _links: string[] = [];

  // Extract from any <TAG href=""> to crawl
  if (crawlLinks) {
    await walk(parseHTML(html), (node) => {
      if (!node.attributes?.href) {
        return;
      }

      const link = escapeHtml(node.attributes.href);
      const decodedLink = tryDecodeURIComponent(link);
      if (
        decodedLink !== undefined &&
        !decodedLink.startsWith("#") &&
        allowedExtensions.has(getExtension(link))
      ) {
        _links.push(link);
      }
    });
  }

  // Extract from x-nitro-prerender headers
  const header = res.headers.get("x-nitro-prerender") || "";
  for (const value of header.split(",")) {
    const link = tryDecodeURIComponent(value.trim());
    if (link) {
      _links.push(link);
    }
  }

  for (const link of _links.filter(Boolean)) {
    const _link = parseURL(link);
    if (_link.protocol || _link.host) {
      continue;
    }
    if (!_link.pathname.startsWith("/")) {
      const fromURL = new URL(from, "http://localhost");
      _link.pathname = new URL(_link.pathname, fromURL).pathname;
    }
    links.push(_link.pathname + _link.search);
  }
  for (const _link of links) {
    // Keyed by the decoded route relative to `baseURL`
    let link: string;
    try {
      link = decodeURI(withoutBase(_link, baseURL));
    } catch {
      continue;
    }
    const _parents = linkParents.get(link);
    if (_parents) {
      _parents.add(from);
    } else {
      linkParents.set(link, new Set([from]));
    }
  }
  return links;
}

function tryDecodeURIComponent(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

const EXT_REGEX = /\.(?:[\da-z]+|[\dA-Z]+)$/;

function getExtension(link: string): string {
  const pathname = parseURL(link).pathname;
  return (pathname.match(EXT_REGEX) || [])[0]?.toLowerCase() || "";
}

export function getLinkParents(route: string): string[] {
  return [...(linkParents.get(route) ?? [])];
}

export function clearLinkParents() {
  linkParents.clear();
}

export function formatPrerenderRoute(route: PrerenderRoute, opts: { verbose?: boolean } = {}) {
  let str = `  ├─ ${route.route} (${route.generateTimeMS}ms)`;

  if (route.error) {
    const parents = route.linkedFrom;
    const errorColor = colors[route.error.status === 404 ? "yellow" : "red"];
    const errorLead = parents?.length ? "├──" : "└──";
    str += `\n  │ ${errorLead} ${errorColor(route.error.message || "unknown error")}`;

    if (parents?.length) {
      const shown = opts.verbose ? parents : parents.slice(0, MAX_LINK_PARENTS);
      str += `\n${shown.map((link) => `  │ └── Linked from ${link}`).join("\n")}`;
      const hidden = parents.length - shown.length;
      if (hidden > 0) {
        str += `\n  │ └── ...and ${hidden} more (enable the debug option to list all)`;
      }
    }
  }

  if (route.skip) {
    str += colors.gray(" (skipped)");
  }

  return colors.gray(str);
}

// prettier-ignore
type IgnorePattern =
  | string
  | RegExp
  | ((path: string) => undefined | null | boolean);
export function matchesIgnorePattern(path: string, pattern: IgnorePattern) {
  if (typeof pattern === "string") {
    if (!PATTERN_MARKER_RE.test(pattern)) {
      return path.startsWith(pattern);
    }
    let regexp = ignorePatternCache.get(pattern);
    if (!regexp) {
      regexp = routeToRegExp(pattern);
      ignorePatternCache.set(pattern, regexp);
    }
    return regexp.test(path.split("?", 1)[0]!);
  }

  if (typeof pattern === "function") {
    return pattern(path) === true;
  }

  if (pattern instanceof RegExp) {
    return path.search(pattern) !== -1;
  }

  return false;
}

const PATTERN_MARKER_RE = /[*:]/;

const ignorePatternCache = new Map<string, RegExp>();
