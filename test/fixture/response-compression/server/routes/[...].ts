import { defineHandler } from "h3";

const body = "compressible response. ".repeat(100);
const encoder = new TextEncoder();
const streamGates = new Map<string, () => void>();
const textHeaders = {
  "content-type": "text/plain; charset=utf-8",
  etag: '"payload"',
  "content-md5": "original",
  digest: "sha-256=original",
  "content-digest": "sha-256=original",
  "repr-digest": "sha-256=original",
  vary: "Origin",
};

export default defineHandler((event) => {
  const path = event.url.pathname;
  if (path.startsWith("/release/")) {
    const id = path.slice("/release/".length);
    const release = streamGates.get(id);
    if (!release) return new Response(null, { status: 404 });
    streamGates.delete(id);
    release();
    return new Response(null, { status: 204 });
  }
  if (path === "/small") {
    return new Response("sentinel", { headers: { "content-type": "text/plain" } });
  }
  if (path === "/no-transform/response") {
    return new Response("sentinel", {
      headers: { "cache-control": "NO-TRANSFORM", "content-type": "text/plain" },
    });
  }
  if (path === "/status/204" || path === "/status/205" || path === "/status/304") {
    return new Response(null, { status: Number(path.split("/").pop()) });
  }
  if (path === "/range") {
    return new Response("sentinel", {
      status: 206,
      headers: { "content-range": "bytes 0-7/8", "content-type": "text/plain" },
    });
  }
  if (path === "/type/missing") {
    return new Response(new Uint8Array(1500).fill(7), { headers: {} });
  }
  if (path === "/type/binary") {
    return new Response("sentinel", {
      headers: { "content-type": "application/octet-stream" },
    });
  }
  if (path === "/type/jpeg") {
    return new Response("sentinel", { headers: { "content-type": "image/jpeg" } });
  }
  if (path === "/sse" || path === "/stream") {
    const id = event.url.searchParams.get("id");
    if (!id) return new Response("missing stream id", { status: 400 });
    const isSse = path === "/sse";
    const firstPayload = isSse ? `data: ${"sse".repeat(350)}\n\n` : "first marker; ";
    const secondPayload = isSse ? "data: done\n\n" : "second marker";
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(firstPayload));
          streamGates.set(id, () => {
            controller.enqueue(encoder.encode(secondPayload));
            controller.close();
          });
        },
        cancel() {
          streamGates.delete(id);
        },
      }),
      {
        headers: {
          "content-type": isSse ? "text/event-stream" : "text/plain",
        },
      }
    );
  }
  if (path === "/weak") {
    return new Response(body, {
      headers: {
        "content-type": "text/plain",
        etag: 'W/"payload"',
        vary: "accept-encoding, Origin",
      },
    });
  }
  if (path === "/encoded") {
    return new Response("sentinel", {
      headers: { "content-encoding": "custom", "content-type": "text/plain" },
    });
  }
  if (path === "/no-transform") {
    return new Response("sentinel", {
      headers: { "content-type": "text/plain", vary: "Origin" },
    });
  }
  if (path === "/upstream") {
    return fetch(process.env.RESPONSE_COMPRESSION_UPSTREAM_URL!);
  }
  if (path === "/text") {
    event.res.statusText = "Original Status";
    for (const [name, value] of Object.entries(textHeaders)) {
      event.res.headers.set(name, value);
    }
    return body;
  }
  return new Response(body, {
    status: 200,
    statusText: "Original Status",
    headers: textHeaders,
  });
});
