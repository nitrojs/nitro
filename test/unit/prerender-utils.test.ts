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

  it.each([301, 302, 303, 307, 308])("follows internal %i redirect locations", async (status) => {
    const res = new Response(null, { status, headers: { location: "../target/" } });
    expect(await extractLinks("", "/nested/deep/redirect", res, false)).toEqual([
      "/nested/target/",
    ]);
  });

  it.each([
    ["/a/../admin", "/redirect"],
    ["/x/%2E%2E/admin", "/redirect"],
    ["/x/%2e%2e/admin", "/nested/deep/redirect"],
  ])("normalizes redirect location %s before extraction", async (location, from) => {
    const res = new Response(null, { status: 302, headers: { location } });
    expect(await extractLinks("", from, res, false)).toEqual(["/admin"]);
  });

  it("skips external redirect locations", async () => {
    for (const location of [
      "https://example.com/target",
      "//example.com/target",
      "///external.example/admin",
      "////external.example/admin",
      "/\\external.example/admin",
    ]) {
      const res = new Response(null, { status: 302, headers: { location } });
      expect(await extractLinks("", "/redirect", res, false)).toEqual([]);
    }
  });

  it("keeps relative redirect queries and allowed extensions", async () => {
    const queryRes = new Response(null, {
      status: 302,
      headers: { location: "../target/?q=caf%C3%A9" },
    });
    expect(await extractLinks("", "/nested/deep/redirect", queryRes, false)).toEqual([
      "/nested/target/?q=caf%C3%A9",
    ]);

    const jsonRes = new Response(null, {
      status: 302,
      headers: { location: "../blob-target.json" },
    });
    expect(await extractLinks("", "/nested/deep/redirect", jsonRes, false)).toEqual([
      "/nested/blob-target.json",
    ]);
  });

  it.each([200, 204, 304])("does not follow a location on a %i response", async (status) => {
    const res = new Response(null, { status, headers: { location: "/target" } });
    expect(await extractLinks("", "/redirect", res, false)).toEqual([]);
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
