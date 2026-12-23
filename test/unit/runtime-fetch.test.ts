import { afterEach, describe, expect, it, vi } from "vitest";
import { H3, type H3Event } from "h3";
import type { ServerRequest } from "srvx";

const h3 = new H3().all("/**", (event) => {
  const req = event.req as ServerRequest;
  received.push(req);
  if (req.runtime) {
    req.runtime.name = "mutated";
    (req.runtime as any).sub = true;
  }
  return "ok";
});
const received: ServerRequest[] = [];

vi.mock("#nitro/virtual/routing", () => ({ findRouteRules: () => [] }));
vi.mock("#nitro/virtual/app", () => ({
  createNitroApp: () => ({ fetch: (req: Request) => h3.fetch(req) }),
  initNitroPlugins: () => {},
}));

const internal = await import("../../src/runtime/internal/app.ts");
const entry = await import("../../src/runtime/nitro.ts");

function createParent() {
  const cloudflare = { env: { KV: {} }, context: { waitUntil() {} } } as any;
  const node = { req: {}, res: {} } as any;
  const waitUntil = vi.fn();
  const parent = new Request("http://localhost/parent") as ServerRequest;
  parent.runtime = { name: "cloudflare", cloudflare, node };
  parent.waitUntil = waitUntil;
  parent.ip = "203.0.113.7";
  parent.context = { foo: "bar" };
  return { parent, cloudflare, node, waitUntil };
}

describe.each([
  ["nitro/app", internal],
  ["nitro", entry],
])("runtime fetch (%s)", (_name, { fetch, serverFetch }) => {
  internal.useNitroApp();

  afterEach(() => {
    received.length = 0;
    vi.unstubAllGlobals();
  });

  describe.each([
    ["fetch", fetch],
    ["serverFetch", serverFetch],
  ])("%s", (_fn, call) => {
    it("inherits context, runtime, waitUntil and ip from the parent request", async () => {
      const { parent, cloudflare, waitUntil } = createParent();
      const res = await call("/api/hello", undefined, parent);
      expect(await res.text()).toBe("ok");
      const [req] = received;
      expect(req).not.toBe(parent);
      expect(req.runtime?.cloudflare).toBe(cloudflare);
      expect(req.waitUntil).toBe(waitUntil);
      expect(req.ip).toBe("203.0.113.7");
      expect(req.context?.foo).toBe("bar");
      expect(req.context).not.toBe(parent.context);
    });

    it("inherits from an event", async () => {
      const { parent, cloudflare } = createParent();
      const event = { req: parent, context: { baz: "qux" } } as unknown as H3Event;
      await call("/api/hello", undefined, event);
      const [req] = received;
      expect(req.runtime?.cloudflare).toBe(cloudflare);
      expect(req.ip).toBe("203.0.113.7");
      expect(req.context?.baz).toBe("qux");
    });

    it("does not forward runtime.node to the sub-request", async () => {
      const { parent, node } = createParent();
      await call("/api/hello", undefined, parent);
      expect(received[0].runtime).not.toHaveProperty("node");
      expect(parent.runtime?.node).toBe(node);
    });

    it("isolates the parent runtime from sub-request mutations", async () => {
      const { parent } = createParent();
      await call("/api/hello", undefined, parent);
      expect(received[0].runtime).toMatchObject({ name: "mutated", sub: true });
      expect(parent.runtime?.name).toBe("cloudflare");
      expect(parent.runtime).not.toHaveProperty("sub");
    });

    it("keeps context object calls unchanged", async () => {
      await call("/api/hello", { headers: { "x-test": "1" } }, { foo: "bar" });
      const [req] = received;
      expect(req.context?.foo).toBe("bar");
      expect(req.headers.get("x-test")).toBe("1");
      expect(req.runtime).toBeUndefined();
      expect(req.waitUntil).toBeUndefined();
      expect(req.ip).toBeUndefined();
    });
  });

  it("fetch: sends external URLs to global fetch without request metadata", async () => {
    const globalFetch = vi.fn(async () => new Response("external"));
    vi.stubGlobal("fetch", globalFetch);
    const { parent } = createParent();
    const init = { method: "POST" };
    const res = await fetch("https://example.com/api", init, parent);
    expect(await res.text()).toBe("external");
    expect(received).toHaveLength(0);
    expect(globalFetch).toHaveBeenCalledTimes(1);
    expect(globalFetch.mock.calls[0]).toEqual(["https://example.com/api", init]);
  });

  it("serverFetch: dispatches a Request without init as-is", async () => {
    const { parent } = createParent();
    const request = new Request("http://localhost/api/hello") as ServerRequest;
    await serverFetch(request, undefined, parent);
    expect(received[0]).toBe(request);
    expect(request.context?.foo).toBe("bar");
    expect(request.runtime).toBeUndefined();
    expect(request.waitUntil).toBeUndefined();
    expect(request.ip).toBeUndefined();
  });
});
