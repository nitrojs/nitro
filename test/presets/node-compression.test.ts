import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { execa } from "execa";
import { getRandomPort } from "get-port-please";
import { join } from "pathe";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, createNitro, prepare } from "../../src/builder.ts";
import { waitForServer } from "./_wait-for-server.ts";

const fixtureDir = join(import.meta.dirname, "../fixture/response-compression");
const tempDirs: string[] = [];
const servers: (() => Promise<void>)[] = [];

afterAll(async () => {
  await Promise.all(servers.map((close) => close()));
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.skipIf(process.env.NITRO_BUILDER === "rspack")(
  "nitro:preset:node-server dynamic response compression",
  () => {
    let upstreamUrl: string;

    beforeAll(async () => {
      const upstream = createServer((_request, response) => {
        response.statusCode = 201;
        response.statusMessage = "Upstream Status";
        response.setHeader("content-type", "text/plain; charset=utf-8");
        response.setHeader(
          "content-length",
          String(Buffer.byteLength("compressible response. ".repeat(100)))
        );
        response.setHeader("etag", '"upstream"');
        response.setHeader("repr-digest", "sha-256=:upstream:");
        response.setHeader("vary", "Origin");
        response.end("compressible response. ".repeat(100));
      });
      await new Promise<void>((resolve, reject) => {
        upstream.once("error", reject);
        upstream.listen(0, "127.0.0.1", resolve);
      });
      const address = upstream.address();
      if (!address || typeof address === "string") {
        throw new Error("Expected a TCP upstream address");
      }
      upstreamUrl = `http://127.0.0.1:${address.port}/`;
      servers.push(
        () =>
          new Promise<void>((resolve, reject) => {
            upstream.close((error) => (error ? reject(error) : resolve()));
          })
      );
    });

    describe.each([
      { enabled: false, label: "disabled by default" },
      { enabled: true, label: "explicitly enabled" },
    ])("$label", ({ enabled }) => {
      let url: string;

      beforeAll(async () => {
        const directory = await mkdtemp(join(tmpdir(), "nitro-response-compression-"));
        tempDirs.push(directory);
        const nitro = await createNitro({
          rootDir: fixtureDir,
          serverDir: "./server",
          preset: "node-server",
          responseCompression: enabled,
          compatibilityDate: "latest",
          logLevel: 0,
          output: { dir: directory },
        });
        try {
          await prepare(nitro);
          await build(nitro);
        } finally {
          await nitro.close();
        }
        const port = await getRandomPort();
        const child = execa(process.execPath, [join(directory, "server/index.mjs")], {
          cwd: fixtureDir,
          env: {
            NITRO_PORT: String(port),
            NITRO_HOST: "127.0.0.1",
            RESPONSE_COMPRESSION_UPSTREAM_URL: upstreamUrl,
          },
          reject: false,
        });
        child.stdout?.on("data", (chunk) => process.stdout.write(chunk));
        child.stderr?.on("data", (chunk) => process.stderr.write(chunk));
        servers.push(async () => {
          child.kill("SIGKILL");
          await child;
        });
        url = `http://127.0.0.1:${port}`;
        await waitForServer(`${url}/text`, child.nodeChildProcess);
      });

      const respond = (
        path: string,
        init?: { method?: string; headers?: Record<string, string> }
      ) => rawRequest(url, path, init);

      it.runIf(!enabled)("keeps original responses and Vary untouched", async () => {
        const { response, body } = await respond("/text", {
          headers: { "accept-encoding": "gzip, deflate" },
        });
        expect(response.headers.get("content-encoding")).toBeNull();
        expect(response.headers.get("vary")).toBe("Origin");
        expect(response.headers.get("repr-digest")).toBe("sha-256=original");
        expect(body.toString()).toBe("compressible response. ".repeat(100));
      });

      it.runIf(enabled)("compresses gzip over production HTTP and preserves metadata", async () => {
        const { response, body } = await respond("/text", {
          headers: { "accept-encoding": "deflate;q=0.5, gzip;q=1, *;q=0" },
        });
        expect(response.statusCode).toBe(200);
        expect(response.statusMessage).toBe("Original Status");
        expect(response.headers.get("content-encoding")).toBe("gzip");
        expect(response.headers.get("content-length")).toBeNull();
        expect(response.headers.get("content-md5")).toBeNull();
        expect(response.headers.get("digest")).toBeNull();
        expect(response.headers.get("content-digest")).toBeNull();
        expect(response.headers.get("repr-digest")).toBeNull();
        expect(response.headers.get("vary")).toBe("Origin, Accept-Encoding");
        expect(response.headers.get("etag")).toBe('W/"payload"');
        expect(gunzipSync(body).toString()).toBe("compressible response. ".repeat(100));
      });

      it.runIf(enabled)("compresses a handler's unchanged upstream fetch response", async () => {
        const { response, body } = await respond("/upstream", {
          headers: { "accept-encoding": "gzip" },
        });
        expect(response.statusCode).toBe(201);
        expect(response.statusMessage).toBe("Upstream Status");
        expect(response.headers.get("content-encoding")).toBe("gzip");
        expect(response.headers.get("content-length")).toBeNull();
        expect(response.headers.get("repr-digest")).toBeNull();
        expect(response.headers.get("etag")).toBe('W/"upstream"');
        expect(response.headers.get("vary")).toBe("Origin, Accept-Encoding");
        expect(gunzipSync(body).toString()).toBe("compressible response. ".repeat(100));
      });

      it.runIf(enabled)("honors weights, client identity, and unsupported codecs", async () => {
        const noGzip = await respond("/text", {
          headers: { "accept-encoding": "br, zstd;q=0.8, gzip;q=0" },
        });
        expect(noGzip.response.headers.get("content-encoding")).toBeNull();
        expect(noGzip.response.headers.get("vary")).toBe("Origin");
        expect(noGzip.body.toString()).toBe("compressible response. ".repeat(100));

        const identity = await respond("/text", {
          headers: { "accept-encoding": "identity, gzip;q=0.5" },
        });
        expect(identity.response.headers.get("content-encoding")).toBeNull();
        expect(identity.response.headers.get("vary")).toBe("Origin");
        expect(identity.body.toString()).toBe(noGzip.body.toString());

        const gzip = await respond("/text", {
          headers: { "accept-encoding": "gzip;q=bogus, deflate;level=9;q=0" },
        });
        expect(gzip.response.headers.get("content-encoding")).toBe("gzip");
      });

      it.runIf(enabled)(
        "keeps small, existing encoding, HEAD and range responses exact",
        async () => {
          for (const path of [
            "/small",
            "/encoded",
            "/range",
            "/no-transform",
            "/no-transform/response",
            "/status/204",
            "/status/205",
            "/status/304",
            "/type/missing",
            "/type/binary",
            "/type/jpeg",
          ]) {
            const { response, body } = await respond(path, {
              headers: {
                "accept-encoding": "gzip",
                ...(path === "/range" ? { range: "bytes=0-7" } : {}),
                ...(path === "/no-transform" ? { "cache-control": "no-transform" } : {}),
              },
            });
            expect(response.statusCode, path).toBe(
              path === "/status/204"
                ? 204
                : path === "/status/205"
                  ? 205
                  : path === "/status/304"
                    ? 304
                    : path === "/range"
                      ? 206
                      : 200
            );
            expect(response.headers.get("content-encoding"), path).toBe(
              path === "/encoded" ? "custom" : null
            );
            if (path === "/type/missing") {
              expect(response.headers.get("content-type"), path).toBeNull();
              expect(body.equals(Buffer.alloc(1500, 7)), path).toBe(true);
            } else {
              expect(body.toString(), path).toBe(path.startsWith("/status/") ? "" : "sentinel");
            }
          }
          const head = await respond("/text", {
            method: "HEAD",
            headers: { "accept-encoding": "gzip" },
          });
          expect(head.response.statusCode).toBe(200);
          expect(head.response.headers.get("content-encoding")).toBeNull();
          expect(head.body).toHaveLength(0);
          const invalid = await respond("/text", {
            headers: { "accept-encoding": "gzip", "cache-control": "no-transform=array" },
          });
          expect(invalid.response.headers.get("content-encoding")).toBe("gzip");
          expect(invalid.response.headers.get("vary")).toBe("Origin, Accept-Encoding");
        }
      );

      it.runIf(enabled)("keeps existing weak ETags and duplicates no Vary tokens", async () => {
        const { response } = await respond("/weak", {
          headers: { "accept-encoding": "gzip" },
        });
        expect(response.headers.get("etag")).toBe('W/"payload"');
        expect(response.headers.get("vary")).toBe("accept-encoding, Origin");
      });

      it.runIf(enabled)(
        "streams SSE and a short-prefixed stream live with Accept-Encoding",
        async () => {
          const sseFirst = `data: ${"sse".repeat(350)}\n\n`;
          for (const path of ["/sse", "/stream"]) {
            const firstPayload = path === "/sse" ? sseFirst : "first marker; ";
            const secondPayload = path === "/sse" ? "data: done\n\n" : "second marker";
            const id = randomUUID();
            const { response, message } = await rawRequest(
              url,
              `${path}?id=${id}`,
              { headers: { "accept-encoding": "gzip" } },
              true
            );
            expect(response.headers.get("content-encoding"), path).toBeNull();
            expect(response.headers.get("content-type"), path).toBe(
              path === "/sse" ? "text/event-stream" : "text/plain"
            );
            const chunks = message[Symbol.asyncIterator]();
            const firstChunks: Buffer[] = [];
            let firstBytes = Buffer.alloc(0);
            while (firstBytes.length < Buffer.byteLength(firstPayload)) {
              const next = await nextChunk(chunks, path);
              if (next.done) throw new Error(`${path} stream ended before the first marker`);
              firstChunks.push(Buffer.from(next.value));
              firstBytes = Buffer.concat(firstChunks);
            }
            expect(firstBytes.toString(), path).toBe(firstPayload);
            const released = await rawRequest(url, `/release/${id}`, { method: "POST" });
            expect(released.response.statusCode, path).toBe(204);
            const restChunks: Buffer[] = [];
            for (;;) {
              const next = await nextChunk(chunks, path);
              if (next.done) break;
              restChunks.push(Buffer.from(next.value));
            }
            expect(Buffer.concat([firstBytes, ...restChunks]).toString(), path).toBe(
              firstPayload + secondPayload
            );
          }
        }
      );
    });
  }
);

async function nextChunk<T>(chunks: AsyncIterator<T>, path: string): Promise<IteratorResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      chunks.next(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${path} stream was delayed`)), 1000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function rawRequest(
  url: string,
  path: string,
  init?: { method?: string; headers?: Record<string, string> },
  stream = false
): Promise<{
  response: { headers: Headers; statusCode?: number; statusMessage?: string };
  message: IncomingMessage;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const req = request(
      new URL(path, url),
      { method: init?.method, headers: init?.headers as OutgoingHttpHeaders },
      async (message) => {
        const response = {
          headers: new Headers(
            Object.fromEntries(
              Object.entries(message.headers).flatMap(([name, value]) =>
                value === undefined ? [] : [[name, Array.isArray(value) ? value.join(", ") : value]]
              )
            )
          ),
          statusCode: message.statusCode,
          statusMessage: message.statusMessage,
        };
        if (stream) {
          resolve({ response, message, body: Buffer.alloc(0) });
          return;
        }
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of message) chunks.push(Buffer.from(chunk));
          resolve({ response, message, body: Buffer.concat(chunks) });
        } catch (error) {
          reject(error);
        }
      }
    );
    req.on("error", reject);
    req.end();
  });
}
