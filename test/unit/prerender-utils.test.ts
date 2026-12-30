import { describe, expect, it } from "vitest";
import {
  encodeRoute,
  extractLinks,
  formatPrerenderRoute,
  getLinkParents,
  matchesIgnorePattern,
} from "../../src/prerender/utils.ts";
import type { PrerenderRoute } from "nitro/types";

describe("prerender utils", () => {
  it("encodes routes without encoding escapes again", () => {
    for (const char of ";/?:@&=+$,#") {
      const escape = encodeURIComponent(char);
      expect(encodeRoute(`/a${escape}b`)).toBe(`/a${escape}b`);
      expect(encodeRoute(`/a${escape.toLowerCase()}b`)).toBe(`/a${escape.toLowerCase()}b`);
      expect(encodeRoute(`/a${char}b`)).toBe(`/a${char}b`);
    }
    expect(encodeRoute("/café/a b")).toBe("/caf%C3%A9/a%20b");
    expect(encodeRoute("/caf%C3%A9/a%20b%23")).toBe("/caf%C3%A9/a%20b%23");
    expect(encodeRoute("/50%25/c%2523")).toBe("/50%25/c%2523");
    expect(() => encodeRoute("/100%")).toThrow(URIError);
  });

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

  it("stores parents by the decoded route", async () => {
    await extractLinks(`<a href="/caf%C3%A9">café</a>`, "/", new Response(), true);
    expect(getLinkParents("/café")).toEqual(["/"]);
  });

  it("resolves relative links against the encoded path and reports the decoded parent", async () => {
    const html = `<a href="child">child</a>`;
    const links = await extractLinks(html, "/caf%C3%A9%2523/", new Response(), true);
    expect(links).toEqual(["/caf%C3%A9%2523/child"]);
    expect(getLinkParents("/café%23/child")).toEqual(["/café%23/"]);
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

  it("requests header links by the path they were given, plain or component-encoded", async () => {
    const requested = async (value: string) => {
      const res = new Response(null, { headers: { "x-nitro-prerender": value } });
      return (await extractLinks("", "/", res, false)).map((link) => encodeRoute(link));
    };
    expect(await requested("/raw%2523x, /tags/c%23, /a%2Fb, /caf%C3%A9, /a%2Cb")).toEqual([
      "/raw%2523x",
      "/tags/c%23",
      "/a%2Fb",
      "/caf%C3%A9",
      "/a,b",
    ]);
    const paths = ["/raw%2523x", "/tags/c%23", "/caf%C3%A9", "/a,b"];
    expect(await requested(paths.map((path) => encodeURIComponent(path)).join(", "))).toEqual(
      paths
    );
  });

  it("does not throw when a header link is decoded to a malformed one", async () => {
    const res = new Response(null, { headers: { "x-nitro-prerender": "/ignored%25" } });
    expect(await extractLinks("", "/", res, false)).toEqual(["/ignored%25"]);
    expect(getLinkParents("/ignored%")).toEqual(["/"]);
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
