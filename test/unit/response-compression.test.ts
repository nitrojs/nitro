import { createServer, request as httpRequest } from "node:http";
import { gunzipSync, inflateSync } from "node:zlib";
import { FastResponse, serve } from "srvx";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canCompressResponse,
  hasNoTransform,
  supportedCompressionFormats,
} from "../../src/runtime/internal/_compression.ts";
import {
  compressResponse,
  negotiateEncoding,
  wrapFetchWithResponseCompression,
} from "../../src/runtime/internal/compression.ts";

const body = "compressible response. ".repeat(100);
const text = { "content-type": "text/plain", "content-length": String(body.length) };
const accepts = (value: string) =>
  new Request("http://localhost", { headers: { "accept-encoding": value } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("response compression negotiation", () => {
  it.each([
    ["gzip;q=1, deflate;q=0.5", "gzip"],
    ["deflate;q=0.9, gzip;q=0.5", "deflate"],
    ["br, zstd;q=1, gzip;q=0", ""],
    ["gzip;q=0", ""],
    ["*;q=0", ""],
    ["*;q=0.5", ""],
    ["gzip;q=invalid, deflate;q=0", "gzip"],
    ["GZIP;LEVEL=9", "gzip"],
    ["", ""],
    [",;", ""],
    ["identity;q=0.9, gzip;q=0.8", ""],
    ["gzip, identity", "gzip"],
    ["gzip", "gzip"],
    ["gzip;q=0, deflate;q=0.25, br", "deflate"],
  ] as const)("negotiates %s", (header, encoding) => {
    expect(negotiateEncoding(accepts(header), ["gzip", "deflate"])).toBe(encoding);
  });
});

describe("response compression behavior", () => {
  it("streams known-length responses and updates representation headers", async () => {
    const response = await compressResponse(
      accepts("gzip;q=1, deflate;q=0.5"),
      new Response(body, {
        status: 201,
        statusText: "Created",
        headers: {
          ...text,
          etag: '"original"',
          "content-md5": "md5",
          digest: "sha-256=original",
          "content-digest": "sha-256=original",
          "repr-digest": "sha-256=original",
          vary: "Origin",
        },
      })
    );
    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("content-md5")).toBeNull();
    expect(response.headers.get("digest")).toBeNull();
    expect(response.headers.get("content-digest")).toBeNull();
    expect(response.headers.get("repr-digest")).toBeNull();
    expect(response.headers.get("etag")).toBe('W/"original"');
    expect(response.headers.get("vary")).toBe("Origin, Accept-Encoding");
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
  });

  it("compresses an unknown-length srvx response after one bounded read", async () => {
    const response = await compressResponse(
      accepts("gzip"),
      new FastResponse(body, { headers: { "content-type": "text/plain" } })
    );
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
  });

  it("preserves digest metadata on identity responses", async () => {
    const original = new Response(body, {
      status: 202,
      statusText: "Accepted",
      headers: {
        ...text,
        "repr-digest": "sha-256=original",
        "x-custom": "yes",
      },
    });
    const response = await compressResponse(accepts("gzip;q=0"), original);
    expect(response).toBe(original);
    expect(response.status).toBe(202);
    expect(response.statusText).toBe("Accepted");
    expect(response.headers.get("repr-digest")).toBe("sha-256=original");
    expect(response.headers.get("x-custom")).toBe("yes");
    expect(await response.text()).toBe(body);
  });

  it("honors custom minLength and deflate while preserving status and headers", async () => {
    const known = new Response("x".repeat(20), {
      status: 202,
      statusText: "Accepted",
      headers: {
        "content-type": "text/plain",
        "content-length": "20",
        "repr-digest": "sha-256=small",
        "x-custom": "yes",
      },
    });
    const belowThreshold = await compressResponse(accepts("deflate"), known, {
      minLength: 32,
    });
    expect(belowThreshold).toBe(known);
    expect(belowThreshold.status).toBe(202);
    expect(belowThreshold.statusText).toBe("Accepted");
    expect(belowThreshold.headers.get("content-encoding")).toBeNull();
    expect(belowThreshold.headers.get("repr-digest")).toBe("sha-256=small");
    expect(belowThreshold.headers.get("x-custom")).toBe("yes");
    expect(await belowThreshold.text()).toBe("x".repeat(20));

    const stream = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(20)));
          controller.close();
        },
      }),
      {
        status: 202,
        statusText: "Accepted",
        headers: {
          "content-type": "text/plain",
          "repr-digest": "sha-256=small",
          "x-custom": "yes",
        },
      }
    );
    const replayed = await compressResponse(accepts("deflate"), stream, { minLength: 32 });
    expect(replayed.status).toBe(202);
    expect(replayed.statusText).toBe("Accepted");
    expect(replayed.headers.get("content-encoding")).toBeNull();
    expect(replayed.headers.get("repr-digest")).toBe("sha-256=small");
    expect(replayed.headers.get("x-custom")).toBe("yes");
    expect(await replayed.text()).toBe("x".repeat(20));
    expect(stream.body!.locked).toBe(false);

    const encoded = new Response("x".repeat(20), {
      status: 202,
      statusText: "Accepted",
      headers: {
        "content-type": "text/plain",
        "content-length": "20",
        "repr-digest": "sha-256=small",
        "x-custom": "yes",
      },
    });
    const compressed = await compressResponse(accepts("deflate"), encoded, {
      minLength: 16,
    });
    expect(compressed.status).toBe(202);
    expect(compressed.statusText).toBe("Accepted");
    expect(compressed.headers.get("content-encoding")).toBe("deflate");
    expect(compressed.headers.get("content-length")).toBeNull();
    expect(compressed.headers.get("repr-digest")).toBeNull();
    expect(compressed.headers.get("x-custom")).toBe("yes");
    expect(inflateSync(Buffer.from(await compressed.arrayBuffer())).toString()).toBe(
      "x".repeat(20)
    );
  });

  it("returns identity responses directly without reading", () => {
    const original = new Response(body, { headers: text });
    for (const header of ["gzip;q=0", "identity", "br, zstd"]) {
      expect(compressResponse(accepts(header), original)).toBe(original);
      expect(original.body!.locked).toBe(false);
    }
  });

  it("returns identity without reading for eligibility skips", async () => {
    const locked = new Response(body, { headers: text });
    const lockedReader = locked.body!.getReader();
    const consumed = new Response(body, { headers: text });
    await consumed.arrayBuffer();
    const cases: Array<[Request, Response]> = [
      [
        new Request("http://localhost", { method: "HEAD", headers: { "accept-encoding": "gzip" } }),
        new Response(body, { headers: text }),
      ],
      [accepts("gzip"), new Response(null, { status: 204, headers: text })],
      [accepts("gzip"), new Response(null, { status: 205, headers: text })],
      [accepts("gzip"), new Response(null, { status: 304, headers: text })],
      [accepts("gzip"), new Response(body, { status: 206, headers: text })],
      [accepts("gzip"), new Response(body, { headers: { ...text, "content-encoding": "br" } })],
      [
        accepts("gzip"),
        new Response(body, { headers: { ...text, "content-encoding": "identity" } }),
      ],
      [
        accepts("gzip"),
        new Response(body, { headers: { ...text, "content-range": "bytes 0-20/2200" } }),
      ],
      [
        accepts("gzip"),
        new Response(body, { headers: { ...text, "cache-control": "no-transform" } }),
      ],
      [accepts("gzip"), new Response(body, { headers: { ...text, "content-type": "image/png" } })],
      [
        accepts("gzip"),
        new Response(body, { headers: { "content-type": "application/octet-stream" } }),
      ],
      [accepts("gzip"), new Response(body, { headers: { ...text, "content-length": "1" } })],
      [accepts("gzip"), new Response(body, { headers: { ...text, "content-length": "invalid" } })],
      [accepts("gzip"), new Response(null, { headers: text })],
      [accepts("gzip"), locked],
      [accepts("gzip"), consumed],
    ];
    for (const [request, response] of cases) {
      expect(await compressResponse(request, response)).toBe(response);
    }
    lockedReader.releaseLock();
    expect(canCompressResponse(accepts("gzip"), new Response(body, { headers: text }))).toBe(true);
    expect(canCompressResponse(accepts("gzip"), new Response(null, { headers: text }))).toBe(false);
  });

  it("skips informational statuses, requests with ranges and request no-transform", () => {
    const informational = new Response(body, { headers: text });
    Object.defineProperty(informational, "status", { value: 101 });
    expect(compressResponse(accepts("gzip"), informational)).toBe(informational);
    for (const request of [
      new Request("http://localhost", {
        headers: { "accept-encoding": "gzip", range: "bytes=0-42" },
      }),
      new Request("http://localhost", {
        headers: { "accept-encoding": "gzip", "cache-control": "no-transform" },
      }),
      new Request("http://localhost", {
        headers: { "accept-encoding": "gzip", "cache-control": "private, NO-TRANSFORM, max-age=0" },
      }),
    ]) {
      const original = new Response(body, { headers: text });
      expect(compressResponse(request, original)).toBe(original);
    }
    expect(hasNoTransform(new Headers({ "cache-control": "private, no-transform" }))).toBe(true);
    expect(hasNoTransform(new Headers({ "cache-control": "x-no-transform" }))).toBe(false);
    expect(hasNoTransform(new Headers({ "cache-control": "no-transform=value" }))).toBe(false);
  });

  it("passes through SSE without reading its stream", () => {
    let pulled = false;
    const source = new ReadableStream({
      pull() {
        pulled = true;
      },
    });
    const original = new Response(source, { headers: { "content-type": "text/event-stream" } });
    expect(compressResponse(accepts("gzip"), original)).toBe(original);
    expect(pulled).toBe(false);
    expect(original.body!.locked).toBe(false);
  });

  it("replays small prefixes immediately and releases locks on cancellation", async () => {
    let canceled: unknown;
    const original = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("start;"));
        },
        pull() {
          return new Promise<void>(() => {});
        },
        cancel(reason) {
          canceled = reason;
        },
      }),
      { headers: { "content-type": "text/plain" } }
    );
    const response = await compressResponse(accepts("gzip"), original);
    expect(response.body).not.toBeNull();
    const reader = response.body!.getReader();
    const first = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("prefix replay waited for another chunk")), 1000)
      ),
    ]);
    expect(new TextDecoder().decode(first.value)).toBe("start;");
    await reader.cancel("stop");
    expect(canceled).toBe("stop");
    expect(original.body!.locked).toBe(false);
  });

  it("cancels an unknown-length source when the request aborts before the first chunk", async () => {
    let canceled: unknown;
    let pulled = false;
    let resolveCanceled!: () => void;
    const canceledReady = new Promise<void>((resolve) => {
      resolveCanceled = resolve;
    });
    const original = new Response(
      new ReadableStream(
        {
          pull() {
            pulled = true;
            return new Promise<void>(() => {});
          },
          cancel(reason) {
            canceled = reason;
            resolveCanceled();
          },
        },
        { highWaterMark: 0 }
      ),
      { headers: { "content-type": "text/plain" } }
    );
    const controller = new AbortController();
    const pending = compressResponse(
      new Request("http://localhost", {
        headers: { "accept-encoding": "gzip" },
        signal: controller.signal,
      }),
      original
    );
    await vi.waitFor(() => expect(pulled).toBe(true));
    controller.abort("client gone");
    const response = await pending;
    await canceledReady;
    expect(canceled).toBe("client gone");
    expect(response).toBe(original);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(original.body!.locked).toBe(false);
    const reader = response.body!.getReader();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    reader.releaseLock();
  });

  it("cancels an already-aborted unknown-length source without reading it", async () => {
    let canceled: unknown;
    let pulled = false;
    const original = new Response(
      new ReadableStream(
        {
          pull() {
            pulled = true;
            return new Promise<void>(() => {});
          },
          cancel(reason) {
            canceled = reason;
          },
        },
        { highWaterMark: 0 }
      ),
      { headers: { "content-type": "text/plain" } }
    );
    const controller = new AbortController();
    controller.abort("already gone");
    const response = await compressResponse(
      new Request("http://localhost", {
        headers: { "accept-encoding": "gzip" },
        signal: controller.signal,
      }),
      original
    );
    expect(canceled).toBe("already gone");
    expect(pulled).toBe(false);
    expect(response).toBe(original);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(original.body!.locked).toBe(false);
  });

  it("handles abort cancellation rejection and still releases the source lock", async () => {
    let canceled: unknown;
    const original = new Response(
      new ReadableStream(
        {
          pull() {
            return new Promise<void>(() => {});
          },
          cancel(reason) {
            canceled = reason;
            return Promise.reject(new Error("cancel failed"));
          },
        },
        { highWaterMark: 0 }
      ),
      { headers: { "content-type": "text/plain" } }
    );
    const controller = new AbortController();
    const pending = compressResponse(
      new Request("http://localhost", {
        headers: { "accept-encoding": "gzip" },
        signal: controller.signal,
      }),
      original
    );
    controller.abort("stop");
    const response = await pending;
    expect(canceled).toBe("stop");
    expect(response).toBe(original);
    expect(original.body!.locked).toBe(false);
  });

  it("removes the abort listener once the first read settles", async () => {
    let added = 0;
    let removed = 0;
    const listeners = new Set<() => void>();
    const signal = {
      aborted: false,
      reason: undefined,
      addEventListener(_type: string, listener: () => void) {
        added++;
        listeners.add(listener);
      },
      removeEventListener(_type: string, listener: () => void) {
        removed++;
        listeners.delete(listener);
      },
    } as unknown as AbortSignal;
    const original = new Response(body, { headers: { "content-type": "text/plain" } });
    const request = {
      method: "GET",
      headers: new Headers({ "accept-encoding": "gzip" }),
      signal,
    } as unknown as Request;
    const response = await compressResponse(request, original);
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(added).toBe(1);
    expect(removed).toBe(1);
    expect(listeners.size).toBe(0);
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
    expect(original.body!.locked).toBe(false);
  });

  it("compresses unknown-length responses when request.signal is absent", async () => {
    const original = new Response(body, { headers: { "content-type": "text/plain" } });
    const request = {
      method: "GET",
      headers: new Headers({ "accept-encoding": "gzip" }),
    } as unknown as Request;
    const response = await compressResponse(request, original);
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
  });

  it("removes the abort listener when an abort cancels the pending first read", async () => {
    let added = 0;
    let removed = 0;
    let isAborted = false;
    let abortReason: unknown;
    const listeners = new Set<() => void>();
    const signal = {
      get aborted() {
        return isAborted;
      },
      get reason() {
        return abortReason;
      },
      addEventListener(_type: string, listener: () => void) {
        added++;
        listeners.add(listener);
      },
      removeEventListener(_type: string, listener: () => void) {
        removed++;
        listeners.delete(listener);
      },
    } as unknown as AbortSignal;
    let cancelCount = 0;
    const original = new Response(
      new ReadableStream(
        {
          pull() {
            return new Promise<void>(() => {});
          },
          cancel() {
            cancelCount++;
            return new Promise<void>(() => {});
          },
        },
        { highWaterMark: 0 }
      ),
      { headers: { "content-type": "text/plain" } }
    );
    const request = {
      method: "GET",
      headers: new Headers({ "accept-encoding": "gzip" }),
      signal,
    } as unknown as Request;
    const pending = compressResponse(request, original);
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    isAborted = true;
    abortReason = new Error("client gone");
    for (const listener of [...listeners]) listener();
    const response = await within(pending, "aborted read waited for source cancellation");
    expect(response).toBe(original);
    expect(cancelCount).toBe(1);
    expect(original.body!.locked).toBe(false);
    expect(added).toBe(1);
    expect(removed).toBe(1);
    expect(listeners.size).toBe(0);
  });

  it("releases the source lock and returns the original response when the first read fails", async () => {
    let canceled = false;
    let added = 0;
    let removed = 0;
    const listeners = new Set<() => void>();
    const signal = {
      aborted: false,
      reason: undefined,
      addEventListener(_type: string, listener: () => void) {
        added++;
        listeners.add(listener);
      },
      removeEventListener(_type: string, listener: () => void) {
        removed++;
        listeners.delete(listener);
      },
    } as unknown as AbortSignal;
    const original = new Response(
      new ReadableStream(
        {
          pull() {
            throw new Error("stream failed");
          },
          cancel() {
            canceled = true;
          },
        },
        { highWaterMark: 0 }
      ),
      { headers: { "content-type": "text/plain" } }
    );
    const request = {
      method: "GET",
      headers: new Headers({ "accept-encoding": "gzip" }),
      signal,
    } as unknown as Request;
    const response = await compressResponse(request, original);
    expect(response).toBe(original);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(canceled).toBe(false);
    expect(original.body!.locked).toBe(false);
    expect(added).toBe(1);
    expect(removed).toBe(1);
    expect(listeners.size).toBe(0);
  });

  it("does not wait for source cancellation after an aborted first read", async () => {
    let cancelCount = 0;
    let canceledReason: unknown;
    let pulled = false;
    const original = new Response(
      new ReadableStream(
        {
          pull() {
            pulled = true;
            return new Promise<void>(() => {});
          },
          cancel(reason) {
            cancelCount++;
            canceledReason = reason;
            return new Promise<void>(() => {});
          },
        },
        { highWaterMark: 0 }
      ),
      {
        status: 201,
        statusText: "Upstream Status",
        headers: { "content-type": "text/plain" },
      }
    );
    const controller = new AbortController();
    const pending = compressResponse(
      new Request("http://localhost", {
        headers: { "accept-encoding": "gzip" },
        signal: controller.signal,
      }),
      original
    );
    await vi.waitFor(() => expect(pulled).toBe(true));
    controller.abort("client gone");
    const response = await within(pending, "aborted read waited for source cancellation");
    expect(response).toBe(original);
    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Upstream Status");
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(cancelCount).toBe(1);
    expect(canceledReason).toBe("client gone");
    expect(original.body!.locked).toBe(false);
    const reader = response.body!.getReader();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    reader.releaseLock();
  });

  it("does not wait for source cancellation when already aborted", async () => {
    let cancelCount = 0;
    let canceledReason: unknown;
    let pulled = false;
    const original = new Response(
      new ReadableStream(
        {
          pull() {
            pulled = true;
            return new Promise<void>(() => {});
          },
          cancel(reason) {
            cancelCount++;
            canceledReason = reason;
            return new Promise<void>(() => {});
          },
        },
        { highWaterMark: 0 }
      ),
      { headers: { "content-type": "text/plain" } }
    );
    const controller = new AbortController();
    controller.abort("already gone");
    const response = await within(
      compressResponse(
        new Request("http://localhost", {
          headers: { "accept-encoding": "gzip" },
          signal: controller.signal,
        }),
        original
      ),
      "already-aborted response waited for source cancellation"
    );
    expect(response).toBe(original);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(cancelCount).toBe(1);
    expect(canceledReason).toBe("already gone");
    expect(pulled).toBe(false);
    expect(original.body!.locked).toBe(false);
  });

  it("releases an aborted tee branch while a sibling is retained", async () => {
    let pulled = false;
    const source = new ReadableStream(
      {
        pull() {
          pulled = true;
          return new Promise<void>(() => {});
        },
      },
      { highWaterMark: 0 }
    );
    const [branch, sibling] = source.tee();
    const original = new Response(branch, { headers: { "content-type": "text/plain" } });
    const controller = new AbortController();
    const pending = compressResponse(
      new Request("http://localhost", {
        headers: { "accept-encoding": "gzip" },
        signal: controller.signal,
      }),
      original
    );
    try {
      await vi.waitFor(() => expect(pulled).toBe(true));
      controller.abort("tee stop");
      const response = await within(pending, "aborted tee branch waited for source cancellation");
      expect(response).toBe(original);
      expect(response.headers.get("content-encoding")).toBeNull();
      expect(original.body!.locked).toBe(false);
    } finally {
      await sibling.cancel();
    }
  });

  it("forwards cancellation after the first chunk of an unknown-length compressed stream", async () => {
    let canceled: unknown;
    const original = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(1100)));
        },
        pull() {
          return new Promise<void>(() => {});
        },
        cancel(reason) {
          canceled = reason;
        },
      }),
      { headers: { "content-type": "text/plain" } }
    );
    const response = await compressResponse(accepts("gzip"), original);
    expect(response.headers.get("content-encoding")).toBe("gzip");
    await response.body!.cancel("stop");
    await vi.waitFor(() => expect(canceled).toBe("stop"));
    expect(original.body!.locked).toBe(false);
  });

  it("cancels an upstream source when a Node client aborts before the first chunk", async () => {
    let canceled: unknown;
    let signal: AbortSignal | undefined;
    let returned: Response | undefined;
    let resolvePulled!: () => void;
    const pulled = new Promise<void>((resolve) => {
      resolvePulled = resolve;
    });
    let resolveCanceled!: () => void;
    const canceledReady = new Promise<void>((resolve) => {
      resolveCanceled = resolve;
    });
    const original = new Response(
      new ReadableStream(
        {
          pull() {
            resolvePulled();
            return new Promise<void>(() => {});
          },
          cancel(reason) {
            canceled = reason;
            resolveCanceled();
          },
        },
        { highWaterMark: 0 }
      ),
      { status: 201, statusText: "Upstream Status", headers: { "content-type": "text/plain" } }
    );
    const compressedFetch = wrapFetchWithResponseCompression((request) => {
      signal = request.signal;
      return original;
    });
    const server = serve({
      port: 0,
      hostname: "127.0.0.1",
      silent: true,
      fetch: async (request) => {
        returned = await compressedFetch(request);
        return returned;
      },
    });
    await server.ready();
    try {
      const url = new URL(server.url!);
      const client = httpRequest({
        hostname: url.hostname,
        port: Number(url.port),
        path: "/",
        headers: { "accept-encoding": "gzip" },
      });
      client.on("error", () => {});
      client.end();
      await pulled;
      expect(signal).toBeDefined();
      expect(signal!.aborted).toBe(false);
      client.destroy();
      await Promise.race([
        canceledReady,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("source stream was not canceled")), 1000)
        ),
      ]);
      expect(signal!.aborted).toBe(true);
      expect(canceled).toBe(signal!.reason);
      await vi.waitFor(() => expect(returned).toBe(original));
      expect(returned!.headers.get("content-encoding")).toBeNull();
    } finally {
      await server.close(true);
    }
  });

  it("keeps an empty streamed response unchanged and releases its read lock", async () => {
    const original = new Response(
      new ReadableStream({
        start(controller) {
          controller.close();
        },
      }),
      { headers: { "content-type": "text/plain" } }
    );
    const response = await compressResponse(accepts("gzip"), original);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("vary")).toBeNull();
    expect(await response.text()).toBe("");
    expect(original.body!.locked).toBe(false);
  });

  it("replays a small stream to its end and releases the source lock", async () => {
    const original = new Response("short", { headers: { "content-type": "text/plain" } });
    const response = await compressResponse(accepts("gzip"), original);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("vary")).toBeNull();
    expect(await response.text()).toBe("short");
    expect(original.body!.locked).toBe(false);
  });

  it("forwards cancellation through a compressed known-length stream", async () => {
    let canceled: unknown;
    const source = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
      },
      cancel(reason) {
        canceled = reason;
      },
    });
    const response = await compressResponse(
      accepts("gzip"),
      new Response(source, { headers: text })
    );
    expect(response.headers.get("content-encoding")).toBe("gzip");
    await response.body!.cancel("disconnect");
    await vi.waitFor(() => expect(canceled).toBe("disconnect"));
  });

  it("keeps weak ETags and existing Vary tokens intact", async () => {
    const weak = await compressResponse(
      accepts("deflate"),
      new Response(body, {
        headers: { ...text, etag: 'W/"original"', vary: "accept-encoding, Origin" },
      })
    );
    expect(weak.headers.get("etag")).toBe('W/"original"');
    expect(weak.headers.get("vary")).toBe("accept-encoding, Origin");
    expect(inflateSync(Buffer.from(await weak.arrayBuffer())).toString()).toBe(body);
  });

  it("uses a supported codec and leaves unsupported br and zstd identity", async () => {
    class GzipOnlyCompressionStream extends CompressionStream {
      constructor(format: "gzip") {
        if (format !== "gzip") throw new TypeError(`Unsupported format: ${format}`);
        super(format);
      }
    }
    vi.stubGlobal("CompressionStream", GzipOnlyCompressionStream);
    expect(supportedCompressionFormats()).toEqual(["gzip"]);
    const original = new Response(body, { headers: text });
    expect(compressResponse(accepts("br, zstd"), original)).toBe(original);
    const response = await compressResponse(accepts("br, gzip;q=0.8"), original);
    expect(response.headers.get("content-encoding")).toBe("gzip");

    vi.stubGlobal("CompressionStream", undefined);
    expect(supportedCompressionFormats()).toEqual([]);
    const missing = new Response(body, { headers: text });
    expect(compressResponse(accepts("gzip"), missing)).toBe(missing);
    expect(missing.body!.locked).toBe(false);
    expect(missing.headers.get("content-encoding")).toBeNull();

    class UnavailableCompressionStream {
      constructor() {
        throw new TypeError("unsupported codec");
      }
    }
    vi.stubGlobal("CompressionStream", UnavailableCompressionStream);
    expect(supportedCompressionFormats()).toEqual([]);
    const unavailable = new Response(body, { headers: text });
    expect(compressResponse(accepts("gzip"), unavailable)).toBe(unavailable);
    expect(unavailable.body!.locked).toBe(false);
  });

  it("skips missing content types before reading the body", () => {
    const source = new ReadableStream({ start: (controller) => controller.enqueue(body) });
    const original = new Response(source, { headers: { "content-length": String(body.length) } });
    expect(original.headers.get("content-type")).toBeNull();
    expect(compressResponse(accepts("gzip"), original)).toBe(original);
  });

  it("compresses an upstream fetch response through read-only headers without mutating them", async () => {
    const upstream = await startUpstreamServer();
    try {
      const original = await fetch(upstream.url, {
        headers: { "accept-encoding": "identity" },
      });
      const snapshot = [...original.headers];
      const guarded = withReadOnlyHeaders(original);
      expect(() => guarded.headers.set("x-check", "1")).toThrow(TypeError);
      expect(() => guarded.headers.append("x-check", "1")).toThrow(TypeError);
      expect(() => guarded.headers.delete("etag")).toThrow(TypeError);
      expect([...guarded.headers]).toEqual(snapshot);
      const iterated = new Map<string, string>();
      guarded.headers.forEach((value, key) => iterated.set(key, value));
      expect(iterated.get("etag")).toBe('"upstream"');

      const response = await compressResponse(accepts("gzip"), guarded);
      expect(response).not.toBe(guarded);
      expect(response.status).toBe(201);
      expect(response.statusText).toBe("Upstream Status");
      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(response.headers.get("content-length")).toBeNull();
      expect(response.headers.get("repr-digest")).toBeNull();
      expect(response.headers.get("etag")).toBe('W/"upstream"');
      expect(response.headers.get("vary")).toBe("Origin, Accept-Encoding");
      expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
      expect([...original.headers]).toEqual(snapshot);
      expect(original.headers.get("content-encoding")).toBeNull();
      expect(original.headers.get("content-length")).toBe(String(body.length));
      expect(original.headers.get("etag")).toBe('"upstream"');
      expect(original.headers.get("repr-digest")).toBe("sha-256=:upstream:");
      expect(original.headers.get("vary")).toBe("Origin");
    } finally {
      await upstream.close();
    }
  });

  it("leaves a native upstream fetch response's original headers untouched", async () => {
    const upstream = await startUpstreamServer();
    try {
      const original = await fetch(upstream.url, {
        headers: { "accept-encoding": "identity" },
      });
      const snapshot = [...original.headers];
      const response = await compressResponse(accepts("gzip"), original);
      expect(response).not.toBe(original);
      expect(response.status).toBe(201);
      expect(response.statusText).toBe("Upstream Status");
      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(response.headers.get("repr-digest")).toBeNull();
      expect(response.headers.get("etag")).toBe('W/"upstream"');
      expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
      expect([...original.headers]).toEqual(snapshot);
      expect(original.headers.get("content-encoding")).toBeNull();
      expect(original.headers.get("etag")).toBe('"upstream"');
      expect(original.headers.get("repr-digest")).toBe("sha-256=:upstream:");
    } finally {
      await upstream.close();
    }
  });

  it("forwards wrapper arguments and preserves a wildcard Vary", async () => {
    const fetch = vi.fn((request: Request, value: string) => {
      expect(value).toBe("context");
      return new Response(body, { headers: { ...text, vary: "*" } });
    });
    const response = await wrapFetchWithResponseCompression(fetch)(accepts("gzip"), "context");
    expect(response.headers.get("vary")).toBe("*");
    expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
  });
});

async function within<T>(promise: T | Promise<T>, message: string, ms = 1000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function readOnlyHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  for (const method of ["append", "delete", "set"] as const) {
    Object.defineProperty(headers, method, {
      value() {
        throw new TypeError("immutable");
      },
    });
  }
  return headers;
}

function withReadOnlyHeaders(response: Response): Response {
  const headers = readOnlyHeaders(response.headers);
  return new Proxy(response, {
    get(target, property) {
      if (property === "headers") return headers;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function startUpstreamServer() {
  const server = createServer((_request, response) => {
    response.statusCode = 201;
    response.statusMessage = "Upstream Status";
    response.setHeader("content-type", "text/plain");
    response.setHeader("content-length", String(body.length));
    response.setHeader("etag", '"upstream"');
    response.setHeader("repr-digest", "sha-256=:upstream:");
    response.setHeader("vary", "Origin");
    response.end(body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP upstream address");
  }
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
