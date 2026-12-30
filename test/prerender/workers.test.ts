import type { NitroConfig } from "nitro/types";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupFixtures, prerenderFixture } from "./_utils.ts";

const routes = Array.from({ length: 12 }, (_, index) => `/page/${index}`);

/** Prerenders `routes` and returns the thread ids of the workers that rendered them. */
async function prerenderThreads(prerender: NitroConfig["prerender"]) {
  const threads = new Set<string>();
  const { nitro } = await prerenderFixture("workers-fixture", {
    config: {
      prerender: { routes, concurrency: 4, ...prerender },
      hooks: {
        "prerender:route": (route) => {
          threads.add(route.contents!.match(/^<!DOCTYPE html><html><body>\/page\/\d+ (\d+)</)![1]!);
        },
      },
    },
  });
  expect(nitro._prerenderedRoutes!.map((r) => r.route).sort()).toEqual([...routes].sort());
  return threads;
}

describe("prerender workers", () => {
  afterAll(async () => {
    await cleanupFixtures(["workers-fixture", "slow-workers-fixture"]);
  });

  it("renders every route in one worker by default", async () => {
    expect((await prerenderThreads({})).size).toBe(1);
  }, 120_000);

  it("spreads routes across `prerender.workers` workers", async () => {
    expect((await prerenderThreads({ workers: 3 })).size).toBe(3);
  }, 120_000);

  it("waits for slow-starting workers before rendering routes", async () => {
    const { nitro } = await prerenderFixture("slow-workers-fixture", {
      config: { prerender: { routes: ["/", "/about"], concurrency: 2, workers: 2 } },
    });
    expect(nitro._prerenderedRoutes!.map((r) => [r.route, r.error?.status]).sort()).toEqual([
      ["/", undefined],
      ["/about", undefined],
    ]);
  }, 120_000);

  it.each([0, 1.5, Number.NaN])("rejects `prerender.workers: %s`", async (workers) => {
    await expect(
      prerenderFixture("workers-fixture", { config: { prerender: { routes, workers } } })
    ).rejects.toThrow("`prerender.workers` must be a positive integer");
  });

  it("rejects an invalid `prerender.workers` when there is no route to prerender", async () => {
    await expect(
      prerenderFixture("workers-fixture", { config: { prerender: { routes: [], workers: 0 } } })
    ).rejects.toThrow("`prerender.workers` must be a positive integer");
  });
});
