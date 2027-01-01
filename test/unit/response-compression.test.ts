import { createServer } from "node:http";
import { gunzipSync, inflateSync } from "node:zlib";
import { FastResponse } from "srvx";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canCompressResponse, hasNoTransform } from "../../src/runtime/internal/_compression.ts";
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
    const original = new Response(body, { headers: text });
    expect(compressResponse(accepts("br, zstd"), original)).toBe(original);
    const response = await compressResponse(accepts("br, gzip;q=0.8"), original);
    expect(response.headers.get("content-encoding")).toBe("gzip");
    vi.stubGlobal("CompressionStream", undefined);
    expect(compressResponse(accepts("gzip"), original)).toBe(original);
  });

  it("skips missing content types before reading the body", () => {
    const source = new ReadableStream({ start: (controller) => controller.enqueue(body) });
    const original = new Response(source, { headers: { "content-length": String(body.length) } });
    expect(original.headers.get("content-type")).toBeNull();
    expect(compressResponse(accepts("gzip"), original)).toBe(original);
  });

  it("compresses an immutable upstream fetch response without mutating its headers", async () => {
    const server = createServer((_request, response) => {
      response.statusCode = 201;
      response.statusMessage = "Upstream Status";
      response.setHeader("content-type", "text/plain");
      response.setHeader("content-length", String(body.length));
      response.setHeader("etag", '"upstream"');
      response.setHeader("vary", "Origin");
      response.end(body);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Expected a TCP upstream address");
      }
      const original = await fetch(`http://127.0.0.1:${address.port}/`, {
        headers: { "accept-encoding": "identity" },
      });
      expect(() => original.headers.set("x-check", "1")).toThrow(TypeError);

      const response = await compressResponse(accepts("gzip"), original);
      expect(response).not.toBe(original);
      expect(response.status).toBe(201);
      expect(response.statusText).toBe("Upstream Status");
      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(response.headers.get("content-length")).toBeNull();
      expect(response.headers.get("etag")).toBe('W/"upstream"');
      expect(response.headers.get("vary")).toBe("Origin, Accept-Encoding");
      expect(original.headers.get("content-encoding")).toBeNull();
      expect(original.headers.get("content-length")).toBe(String(body.length));
      expect(original.headers.get("etag")).toBe('"upstream"');
      expect(original.headers.get("vary")).toBe("Origin");
      expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(body);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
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
