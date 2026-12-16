import { describe, expect, it } from "vitest";
import { normalizeRouteDest } from "../../src/presets/vercel/_utils.ts";
import { sanitizeConsumerName } from "../../src/presets/vercel/functions.ts";
import { resolvePrerenderConfig } from "../../src/presets/vercel/isr.ts";

describe("vercel: normalizeRouteDest", () => {
  it.each([
    ["/", "index"],
    ["/api/hello", "api/hello"],
    ["/api/:id", "api/[id]"],
    ["/blog/**", "blog/[...]"],
    ["/blog/**:slug", "blog/[...slug]"],
    ["/files/:path(.*)", "files/[...path]"],
    ["/a/*", "a/[...]"],
    ["/v1:beta/x", "[v1_beta]/x"],
    ["/weird name/x", "weird-name/x"],
    ["/_vercel/tasks", "_vercel/tasks"],
  ])("%s -> %s", (route, dest) => {
    expect(normalizeRouteDest(route)).toBe(dest);
  });
});

describe("vercel: sanitizeConsumerName", () => {
  it.each([
    ["_vercel/queues/consumer", "__vercel_Squeues_Sconsumer"],
    ["api/q_x.y", "api_Sq__x_Dy"],
    ["api/[id]", "api_S_5Bid_5D"],
    ["a b-c", "a_20b-c"],
  ])("%s -> %s", (functionPath, consumer) => {
    expect(sanitizeConsumerName(functionPath)).toBe(consumer);
  });
});

describe("vercel: resolvePrerenderConfig", () => {
  it("normalizes the isr shorthands", () => {
    expect(resolvePrerenderConfig(true)).toEqual({ expiration: false });
    expect(resolvePrerenderConfig(60, "token")).toEqual({ expiration: 60, bypassToken: "token" });
  });

  it("enables passQuery and adds the ISR route param to allowQuery", () => {
    expect(resolvePrerenderConfig({ allowQuery: ["q"] })).toEqual({
      expiration: false,
      allowQuery: ["q", "__isr_route"],
      passQuery: true,
    });
    expect(resolvePrerenderConfig({ allowQuery: ["q"], passQuery: false }).passQuery).toBe(false);
    expect(resolvePrerenderConfig({ allowQuery: [] })).toEqual({
      expiration: false,
      allowQuery: ["__isr_route"],
    });
  });
});
