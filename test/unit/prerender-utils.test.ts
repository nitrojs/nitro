import { describe, expect, it } from "vitest";
import {
  extractLinks,
  formatPrerenderRoute,
  getLinkParents,
  matchesIgnorePattern,
} from "../../src/prerender/utils.ts";
import type { PrerenderRoute } from "nitro/types";

describe("prerender utils", () => {
  it("reports parents of crawled links by their `baseURL`-relative route", async () => {
    const links = await extractLinks(
      `<a href="/base/missing">missing</a>`,
      "/base/parent",
      new Response(),
      true,
      "/base/"
    );
    expect(links).toEqual(["/base/missing"]);

    const error = Object.assign(new Error("[404] Not Found"), { status: 404 });
    expect(getLinkParents("/missing")).toEqual(["/base/parent"]);
    expect(formatPrerenderRoute({ route: "/missing", error } as PrerenderRoute)).not.toContain(
      "Linked from"
    );
    const route = {
      route: "/missing",
      error,
      linkedFrom: getLinkParents("/missing"),
    } as PrerenderRoute;
    expect(formatPrerenderRoute(route)).toContain("Linked from /base/parent");
  });

  it("limits the listed parents of a failed route unless verbose", () => {
    const error = Object.assign(new Error("[404] Not Found"), { status: 404 });
    const linkedFrom = Array.from({ length: 8 }, (_, i) => `/page-${i + 1}`);
    const route = { route: "/missing", error, linkedFrom } as PrerenderRoute;

    const short = formatPrerenderRoute(route);
    expect(short).toContain("Linked from /page-5");
    expect(short).not.toContain("Linked from /page-6");
    expect(short).toContain("...and 3 more (enable the debug option to list all)");

    const full = formatPrerenderRoute(route, { verbose: true });
    expect(full).toContain("Linked from /page-8");
    expect(full).not.toContain("to list all)");

    const fewer = { ...route, linkedFrom: linkedFrom.slice(0, 5) };
    expect(formatPrerenderRoute(fewer)).not.toContain("to list all)");
  });

  it("stores parents by the decoded route", async () => {
    await extractLinks(`<a href="/caf%C3%A9">café</a>`, "/", new Response(), true);
    expect(getLinkParents("/café")).toEqual(["/"]);
  });

  it("skips crawled links it cannot decode", async () => {
    const links = await extractLinks(
      `<a href="/price/100%">price</a><a href="/a%20b">a</a><a href="/about">about</a>`,
      "/",
      new Response(),
      true
    );
    expect(links).toEqual(["/a%20b", "/about"]);
  });

  it("skips links with an uppercase file extension", async () => {
    const links = await extractLinks(
      `<a href="/brochure.pdf">a</a><a href="/brochure.PDF">b</a><a href="/data.JSON">c</a><a href="/about">d</a>`,
      "/",
      new Response(),
      true
    );
    expect(links).toEqual(["/data.JSON", "/about"]);
  });

  it("crawls links ending with a mixed-case dotted name", async () => {
    const links = await extractLinks(
      `<a href="/api/System.String">a</a>`,
      "/",
      new Response(),
      true
    );
    expect(links).toEqual(["/api/System.String"]);
  });

  it("skips header links it cannot decode", async () => {
    const res = new Response(null, { headers: { "x-nitro-prerender": "/ignored%,/api/ok" } });
    expect(await extractLinks("", "/", res, false)).toEqual(["/api/ok"]);
  });

  it("does not throw when a header link cannot be decoded", async () => {
    const res = new Response(null, { headers: { "x-nitro-prerender": "/ignored%25" } });
    expect(await extractLinks("", "/", res, false)).toEqual(["/ignored%"]);
    expect(getLinkParents("/ignored%")).toEqual([]);
  });

  describe("matchesIgnorePattern", () => {
    const matches = (pattern: Parameters<typeof matchesIgnorePattern>[1], paths: string[]) =>
      paths.filter((path) => matchesIgnorePattern(path, pattern));
    const paths = ["/blog", "/blog/", "/blog/post", "/blog/a/b", "/blog-post", "/about"];

    it("matches a plain string as a prefix", () => {
      expect(matches("/blog", paths)).toEqual([
        "/blog",
        "/blog/",
        "/blog/post",
        "/blog/a/b",
        "/blog-post",
      ]);
      expect(matches("/blog/", paths)).toEqual(["/blog/", "/blog/post", "/blog/a/b"]);
    });

    it("matches `**` across segments", () => {
      expect(matches("/blog/**", paths)).toEqual(["/blog", "/blog/", "/blog/post", "/blog/a/b"]);
    });

    it("matches a trailing `*` across segments, like `**`", () => {
      expect(matches("/blog/*", paths)).toEqual(["/blog", "/blog/", "/blog/post", "/blog/a/b"]);
    });

    it("matches a `:param` as a single segment", () => {
      const paths = ["/users", "/users/1", "/users/1/", "/users/1/posts", "/users/1?tab=a"];
      expect(matches("/users/:id", paths)).toEqual(["/users/1", "/users/1/", "/users/1?tab=a"]);
    });

    it("matches a pattern against the path without its query", () => {
      expect(matchesIgnorePattern("/a/b/c?x=1", "/a/:id/c")).toBe(true);
    });

    it("matches a RegExp", () => {
      expect(matches(/post$/, paths)).toEqual(["/blog/post", "/blog-post"]);
    });

    it("matches consecutive paths with a global or sticky RegExp", () => {
      const paths = ["/draft/one", "/draft/two", "/public", "/public/draft/one"];
      expect(matches(/\/draft\//g, paths)).toEqual([
        "/draft/one",
        "/draft/two",
        "/public/draft/one",
      ]);
      expect(matches(/\/draft\//y, paths)).toEqual(["/draft/one", "/draft/two"]);
    });

    it("matches a function returning `true`", () => {
      expect(matches((path) => path.includes("a/b"), paths)).toEqual(["/blog/a/b"]);
      expect(matches(() => undefined, paths)).toEqual([]);
    });
  });
});
