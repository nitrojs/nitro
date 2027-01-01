export const DEFAULT_COMPRESSION_MIN_LENGTH = 1024;

const RESPONSE_COMPRESSION_FORMATS = ["gzip", "deflate"] as const;

export type ResponseCompressionEncoding = (typeof RESPONSE_COMPRESSION_FORMATS)[number];

export function negotiateEncoding(
  request: Request,
  supported: readonly ResponseCompressionEncoding[]
): ResponseCompressionEncoding | "" {
  const weights = parseAcceptEncoding(request.headers.get("accept-encoding"));
  if (weights.size === 0) return "";
  const identityWeight =
    weights.get("identity") ?? (supported.some((encoding) => weights.has(encoding)) ? -1 : 1);
  let selected: ResponseCompressionEncoding | "" = "";
  let selectedWeight = 0;
  for (const encoding of supported) {
    const weight = weights.get(encoding) ?? weights.get("*") ?? 0;
    if (weight > selectedWeight || (!selected && weight > 0)) {
      selected = encoding;
      selectedWeight = weight;
    }
  }
  return identityWeight > selectedWeight ? "" : selected;
}

export function supportedCompressionFormats(): readonly ResponseCompressionEncoding[] {
  const provider = globalThis.CompressionStream;
  if (!provider) return [];
  return RESPONSE_COMPRESSION_FORMATS.filter((encoding) => {
    try {
      new provider(encoding);
      return true;
    } catch {
      return false;
    }
  });
}

export function hasNoTransform(headers: Headers): boolean {
  return (headers.get("cache-control") ?? "")
    .split(",")
    .some((directive) => directive.trim().toLowerCase() === "no-transform");
}

export function canCompressResponse(request: Request, response: Response): boolean {
  const status = response.status;
  if (
    request.method === "HEAD" ||
    status < 200 ||
    status === 204 ||
    status === 205 ||
    status === 206 ||
    status === 304 ||
    response.body === null ||
    response.bodyUsed ||
    response.body.locked ||
    request.headers.has("range") ||
    response.headers.has("content-range") ||
    response.headers.has("content-encoding") ||
    hasNoTransform(request.headers) ||
    hasNoTransform(response.headers)
  ) {
    return false;
  }
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (!type || type === "text/event-stream") return false;
  if (type.startsWith("text/")) return true;
  const [kind, subtype = ""] = type.split("/", 2);
  if (["application", "message"].includes(kind)) {
    return (
      /^(?:javascript|json|xml|yaml|x-www-form-urlencoded)$/.test(subtype) ||
      /\+(?:json|xml|yaml|javascript)$/.test(subtype)
    );
  }
  return false;
}

export function responseInit(response: Response): ResponseInit {
  return { status: response.status, statusText: response.statusText, headers: response.headers };
}

function parseAcceptEncoding(header: string | null): Map<string, number> {
  const weights = new Map<string, number>();
  if (header === null) return weights;
  for (const entry of header.split(",")) {
    const [name, ...parameters] = entry.split(";");
    const encoding = name.trim().toLowerCase();
    if (!encoding || weights.has(encoding)) continue;
    let weight = 1;
    for (const parameter of parameters) {
      const [key, value = ""] = parameter.split("=");
      if (key.trim().toLowerCase() !== "q") continue;
      const q = value.trim();
      weight = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(q) ? Number(q) : 1;
    }
    weights.set(encoding, weight);
  }
  return weights;
}
