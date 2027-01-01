import type { ResponseCompressionOptions } from "../../types/srvx.ts";
import {
  canCompressResponse,
  DEFAULT_COMPRESSION_MIN_LENGTH,
  negotiateEncoding,
  responseInit,
  supportedCompressionFormats,
} from "./_compression.ts";

export { negotiateEncoding } from "./_compression.ts";

export function wrapFetchWithResponseCompression<
  Fetch extends (request: Request, ...args: any[]) => Response | Promise<Response>,
>(fetch: Fetch, options: ResponseCompressionOptions = {}): Fetch {
  return ((request: Request, ...args: any[]) =>
    Promise.resolve(fetch(request, ...args)).then((response) =>
      compressResponse(request, response, options)
    )) as Fetch;
}

export function compressResponse(
  request: Request,
  response: Response,
  options: ResponseCompressionOptions = {}
): Response | Promise<Response> {
  if (!canCompressResponse(request, response)) return response;
  const encoding = negotiateEncoding(request, supportedCompressionFormats());
  if (!encoding) return response;
  const configuredMinLength = options.minLength;
  const minLength =
    configuredMinLength !== undefined &&
    Number.isSafeInteger(configuredMinLength) &&
    configuredMinLength >= 0
      ? configuredMinLength
      : DEFAULT_COMPRESSION_MIN_LENGTH;
  const rawLength = response.headers.get("content-length")?.trim();
  if (rawLength !== undefined) {
    const length = /^\d+$/.test(rawLength) ? Number(rawLength) : -1;
    if (!Number.isSafeInteger(length) || length === 0 || length < minLength) {
      return response;
    }
    return encodedResponse(response, response.body!, encoding);
  }
  return prepareUnknownLength(response, encoding, minLength, request.signal);
}

async function prepareUnknownLength(
  response: Response,
  encoding: "gzip" | "deflate",
  minLength: number,
  signal?: AbortSignal
): Promise<Response> {
  const body = response.body!;
  if (signal?.aborted) {
    body.cancel(signal.reason).catch(() => {});
    return response;
  }
  const reader = body.getReader();
  let aborted = false;
  let listening = false;
  const onAbort = () => {
    if (!listening) return;
    listening = false;
    signal?.removeEventListener("abort", onAbort);
    aborted = true;
    reader.cancel(signal?.reason).catch(() => {});
  };
  if (signal) {
    listening = true;
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  }
  if (aborted) {
    reader.releaseLock();
    return response;
  }
  let first: ReadableStreamReadResult<Uint8Array> | undefined;
  try {
    first = await reader.read();
  } catch {
    first = undefined;
  } finally {
    if (listening) {
      listening = false;
      signal?.removeEventListener("abort", onAbort);
    }
  }
  if (aborted) {
    reader.releaseLock();
    return response;
  }
  if (!first) {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    return response;
  }
  const replay = new ReadableStream<Uint8Array>({
    start(controller) {
      if (first.value) controller.enqueue(first.value);
    },
    async pull(controller) {
      if (first.done) {
        reader.releaseLock();
        return controller.close();
      }
      try {
        const { value, done } = await reader.read();
        if (done) {
          reader.releaseLock();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        reader.releaseLock();
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason).finally(() => reader.releaseLock());
    },
  });
  if (minLength > 0 && (first.value?.byteLength ?? 0) < minLength) {
    return new Response(replay, responseInit(response));
  }
  return encodedResponse(response, replay, encoding);
}

function encodedResponse(
  response: Response,
  body: ReadableStream<Uint8Array>,
  encoding: "gzip" | "deflate"
): Response {
  const headers = new Headers(response.headers);
  headers.set("content-encoding", encoding);
  headers.delete("content-length");
  headers.delete("content-md5");
  headers.delete("digest");
  headers.delete("content-digest");
  headers.delete("repr-digest");
  const etag = headers.get("etag");
  if (etag && !/^W\//i.test(etag)) headers.set("etag", `W/${etag}`);
  const vary = headers.get("vary");
  if (
    vary?.trim() !== "*" &&
    !vary?.split(",").some((value) => value.trim().toLowerCase() === "accept-encoding")
  ) {
    headers.append("vary", "Accept-Encoding");
  }
  const compressor = new CompressionStream(encoding) as unknown as TransformStream<
    Uint8Array,
    Uint8Array
  >;
  return new Response(body.pipeThrough(compressor), {
    ...responseInit(response),
    headers,
  });
}
