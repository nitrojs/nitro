import { describe, expect, it } from "vitest";
import { isrRouteRewrite } from "../../src/presets/vercel/runtime/isr.ts";

describe("isrRouteRewrite", () => {
  it("returns undefined when there is no ISR routing param", () => {
    expect(isrRouteRewrite("/index-isr", null)).toBeUndefined();
    expect(isrRouteRewrite("/index-isr?foo=bar", null)).toBeUndefined();
    expect(isrRouteRewrite("/index-isr", "foo=bar")).toBeUndefined();
  });

  describe("header-less branch (query on request URL)", () => {
    it("rewrites to the ISR route and drops the routing param", () => {
      expect(isrRouteRewrite("/index-isr?__isr_route=%2F", null)).toEqual(["/", ""]);
    });

    it("preserves other query params", () => {
      expect(isrRouteRewrite("/index-isr?__isr_route=%2F&lang=es", null)).toEqual(["/", "lang=es"]);
    });
  });

  describe("x-now-route-matches branch", () => {
    it("rewrites to the ISR route", () => {
      expect(isrRouteRewrite("/index-isr?__isr_route=%2F", "__isr_route=%2F")).toEqual(["/", ""]);
    });

    // Regression: https://github.com/nitrojs/nitro/issues/4408
    // The query string (allowQuery/passQuery params) must reach the render.
    it("preserves allowQuery params from x-now-route-matches", () => {
      expect(
        isrRouteRewrite("/index-isr?__isr_route=%2F&lang=es", "__isr_route=%2F&lang=es")
      ).toEqual(["/", "lang=es"]);
    });

    it("preserves allowQuery params from the request URL", () => {
      expect(isrRouteRewrite("/index-isr?__isr_route=%2F&lang=es", "__isr_route=%2F")).toEqual([
        "/",
        "lang=es",
      ]);
    });

    it("skips Vercel numeric regex-capture groups", () => {
      expect(
        isrRouteRewrite(
          "/posts/hello-isr?__isr_route=%2Fposts%2Fhello&lang=es",
          "0=%2Fposts%2Fhello&__isr_route=%2Fposts%2Fhello&lang=es"
        )
      ).toEqual(["/posts/hello", "lang=es"]);
    });

    // Regression: named route capture groups (e.g. `slug` for `/posts/:slug`)
    // are emitted by normalizeRouteSrc and echoed in `x-now-route-matches`.
    // They must not leak into the preserved query.
    it("skips Vercel named regex-capture groups", () => {
      expect(
        isrRouteRewrite(
          "/posts/hello-isr?__isr_route=%2Fposts%2Fhello&lang=es",
          "slug=hello&__isr_route=%2Fposts%2Fhello&lang=es"
        )
      ).toEqual(["/posts/hello", "lang=es"]);
    });

    it("preserves repeated (array-style) query params", () => {
      expect(isrRouteRewrite("/index-isr?__isr_route=%2F&tag=a&tag=b", "__isr_route=%2F")).toEqual([
        "/",
        "tag=a&tag=b",
      ]);
    });

    // Regression: https://github.com/nitrojs/nitro/issues/4446
    // `x-now-route-matches` is an undocumented contract that has changed
    // before. When it arrives without the ISR routing param, the identical
    // value is still on the rewritten request URL, so use it instead of
    // giving up and rendering the app for the internal `-isr` path.
    it("falls back to the request query when the header has no ISR param", () => {
      expect(isrRouteRewrite("/schedule-isr?__isr_route=%2Fschedule", "0=schedule")).toEqual([
        "/schedule",
        "",
      ]);
    });

    it("falls back to the request query and keeps other params", () => {
      expect(
        isrRouteRewrite("/schedule-isr?__isr_route=%2Fschedule&lang=es", "0=schedule")
      ).toEqual(["/schedule", "lang=es"]);
    });
  });

  // Regression: the routing param is already percent-decoded once by
  // `URLSearchParams`, so it must NOT be decoded a second time. A redundant
  // `decodeURIComponent` over-decodes encoded slugs and throws `URIError` on a
  // literal `%` (e.g. `/posts/100%off`), crashing the function.
  describe("percent-encoded routes are decoded exactly once", () => {
    it("does not throw on a route containing a literal percent", () => {
      // Vercel delivers slug `100%off` as `__isr_route=%2Fposts%2F100%25off`.
      expect(isrRouteRewrite("/x?__isr_route=%2Fposts%2F100%25off", null)).toEqual([
        "/posts/100%off",
        "",
      ]);
    });

    it("does not over-decode an encoded sequence in the route", () => {
      // Slug `a%2520b` arrives as `__isr_route=%2Fposts%2Fa%252520b`.
      expect(isrRouteRewrite("/x?__isr_route=%2Fposts%2Fa%252520b", null)).toEqual([
        "/posts/a%2520b",
        "",
      ]);
    });

    it("decodes the header branch exactly once too", () => {
      expect(isrRouteRewrite("/x", "__isr_route=%2Fposts%2F100%25off")).toEqual([
        "/posts/100%off",
        "",
      ]);
    });

    it("allows mid-path percent-encoded slashes", () => {
      expect(isrRouteRewrite("/x?__isr_route=%2Fposts%2Ffoo%252Fbar", null)).toEqual([
        "/posts/foo%2Fbar",
        "",
      ]);
      expect(isrRouteRewrite("/x", "__isr_route=%2Fposts%2Ffoo%252Fbar")).toEqual([
        "/posts/foo%2Fbar",
        "",
      ]);
    });
  });

  describe("internal path validation", () => {
    const invalidRoutes: Array<[label: string, raw: string]> = [
      ["protocol-relative double slash", "//evil.example/x"],
      ["protocol-relative triple slash", "///evil.example/x"],
      ["leading encoded slashes", "/%2F%2Fevil.example/x"],
      ["leading lowercase encoded slash", "/%2fevil.example/x"],
      ["leading encoded backslash", "/%5Cevil.example/x"],
      ["leading lowercase encoded backslash", "/%5cevil.example/x"],
      ["slash-backslash", "/\\evil.example/x"],
      ["double backslash", "\\\\evil.example/x"],
      ["mid-path backslash", "/posts\\evil.example/x"],
      ["tab control char", "/\t/evil.example/x"],
      ["newline control char", "/\n/evil.example/x"],
      ["carriage return control char", "/\r/evil.example/x"],
      ["null byte control char", "/\0/evil.example/x"],
      ["DEL control char", "/evil\u007f/x"],
      ["full https URL", "https://evil.example/x"],
      ["full http URL", "http://evil.example/x"],
      ["relative path without leading slash", "admin"],
      ["dot-dot relative path", "../admin"],
      ["leading whitespace", " /admin"],
    ];

    it.each(invalidRoutes)("rejects %s via query param", (_label, raw) => {
      const encoded = encodeURIComponent(raw);
      expect(isrRouteRewrite(`/index-isr?__isr_route=${encoded}&lang=es`, null)).toBeUndefined();
    });

    it.each(invalidRoutes)("rejects %s via x-now-route-matches", (_label, raw) => {
      const encoded = encodeURIComponent(raw);
      expect(
        isrRouteRewrite("/index-isr?lang=es", `__isr_route=${encoded}&lang=es`)
      ).toBeUndefined();
    });

    it("does not fall back to a valid query param when the header has an invalid route", () => {
      expect(
        isrRouteRewrite("/index-isr?__isr_route=%2F", "__isr_route=%2F%2Fevil.example%2Fx")
      ).toBeUndefined();
    });
  });
});
