import { H3, H3Event, type H3RouteMeta, defineHandler as h3DefineHandler } from "h3";
import { defineHandler, getRouteMeta } from "nitro/h3";
import { describe, expect, it } from "vitest";

describe("getRouteMeta", () => {
  it("preserves the H3 defineHandler export", () => {
    expect(defineHandler).toBe(h3DefineHandler);
  });

  it("exposes matched route metadata in global middleware and handlers", async () => {
    const meta: H3RouteMeta = { public: true, owner: "platform" };
    const app = new H3();
    app.use((event, next) => {
      event.res.headers.set("x-route-meta", JSON.stringify(getRouteMeta(event)));
      return next();
    });
    app.get(
      "/api/users/:id",
      defineHandler((event) => getRouteMeta<typeof meta>(event)),
      { meta }
    );

    const response = await app.fetch(new Request("http://localhost/api/users/42"));
    expect(await response.json()).toEqual(meta);
    expect(JSON.parse(response.headers.get("x-route-meta")!)).toEqual(meta);
  });

  it("returns a fresh fallback for a request without a matched route", () => {
    const event = new H3Event(new Request("http://localhost/missing"));

    const fallback = getRouteMeta(event);
    expect(fallback).toEqual({});
    expect(getRouteMeta(event)).not.toBe(fallback);
  });

  it("returns a fresh fallback for a matched route without metadata", () => {
    const event = new H3Event(new Request("http://localhost/no-meta"));
    event.context.matchedRoute = { route: "/no-meta", handler: () => undefined };

    const fallback = getRouteMeta(event);
    expect(fallback).toEqual({});
    expect(getRouteMeta(event)).not.toBe(fallback);
  });
});
