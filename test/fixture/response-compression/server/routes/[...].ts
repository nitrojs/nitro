import { defineHandler } from "h3";

const body = "compressible response. ".repeat(100);
const textHeaders = {
  "content-type": "text/plain; charset=utf-8",
  etag: '"payload"',
  "content-md5": "original",
  digest: "sha-256=original",
  "content-digest": "sha-256=original",
  vary: "Origin",
};

export default defineHandler((event) => {
  const path = event.url.pathname;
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
  if (path === "/type/binary" || path === "/type/missing") {
    return new Response("sentinel", {
      headers: {
        ...(path === "/type/missing" ? {} : { "content-type": "application/octet-stream" }),
      },
    });
  }
  if (path === "/type/jpeg") {
    return new Response("sentinel", { headers: { "content-type": "image/jpeg" } });
  }
  if (path === "/sse" || path === "/stream") {
    let timer: ReturnType<typeof setTimeout>;
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("first marker; "));
          timer = setTimeout(() => {
            controller.enqueue(new TextEncoder().encode("second marker"));
            controller.close();
          }, 100);
        },
        cancel() {
          clearTimeout(timer);
        },
      }),
      {
        headers: {
          "content-type": path === "/sse" ? "text/event-stream" : "text/plain",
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
