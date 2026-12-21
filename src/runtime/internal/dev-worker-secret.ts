/**
 * The dev worker only answers its dev server. env-runner's workers check the token of their
 * runner, except in workerd (`miniflare` runner): there, each worker creates a secret, sends it to
 * the dev server over IPC (`ipc.onOpen`, before the worker reports its address), and the dev server
 * adds it to every request and WebSocket upgrade it forwards (see `src/dev/_worker-secret.ts`).
 *
 * The Vite dev worker (`vite/dev-worker.mjs`) applies the same check.
 */

export const WORKER_SECRET_HEADER = "x-nitro-worker-secret";

export const WORKER_SECRET_EVENT = "nitro:worker-secret";

const secretKey = Symbol.for("nitro.dev.workerSecret");

/**
 * Secret of this worker, kept across entry reloads. Created when the IPC channel opens (workerd only
 * allows random values in handlers); requests before that are refused.
 */
function workerSecret(create?: boolean): string | undefined {
  const store = globalThis as Record<symbol, string | undefined>;
  if (create) {
    store[secretKey] ??= createSecret();
  }
  return store[secretKey];
}

/** Send the secret of this worker to the dev server (from `ipc.onOpen`). */
export function announceWorkerSecret(sendMessage: (message: unknown) => void): void {
  if (isWorkerd()) {
    sendMessage({ type: WORKER_SECRET_EVENT, secret: workerSecret(true) });
  }
}

/**
 * Check that a request comes from the dev server and remove the secret from it.
 *
 * @returns The request to handle, or `undefined` when it does not carry the secret of this worker.
 */
export function verifyWorkerRequest<T extends Request>(req: T): T | undefined {
  if (!isWorkerd()) {
    return req;
  }
  const secret = workerSecret();
  const value = req.headers.get(WORKER_SECRET_HEADER);
  if (!secret || !value || !safeEqual(value, secret)) {
    return undefined;
  }
  return withoutHeader(req, WORKER_SECRET_HEADER);
}

/** Response of the worker to anything that is not its dev server. */
export function workerForbidden(): Response {
  return new Response("Forbidden", {
    status: 403,
    headers: { "content-type": "text/plain", "cache-control": "no-store" },
  });
}

function isWorkerd(): boolean {
  return (
    (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent ===
    "Cloudflare-Workers"
  );
}

function withoutHeader<T extends Request>(req: T, name: string): T {
  const nodeReq = (req as { runtime?: { node?: { req?: NodeLikeRequest } } }).runtime?.node?.req;
  if (nodeReq) {
    removeNodeHeader(nodeReq, name);
  }
  try {
    req.headers.delete(name);
    return req;
  } catch {
    // Immutable headers (workerd): a copy, with what the server adapter added (`runtime`, `ip`)
    const headers = new Headers(req.headers);
    headers.delete(name);
    const copy = new Request(req, { headers }) as T;
    const { headers: _, ...extras } = Object.getOwnPropertyDescriptors(req);
    return Object.defineProperties(copy, extras);
  }
}

interface NodeLikeRequest {
  headers: Record<string, string | string[] | undefined>;
  rawHeaders?: string[];
}

function removeNodeHeader(req: NodeLikeRequest, name: string) {
  delete req.headers[name];
  const raw = req.rawHeaders;
  if (!raw) {
    return;
  }
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    if (raw[i]!.toLowerCase() === name) {
      raw.splice(i, 2);
    }
  }
}

function createSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compares two strings in a time that does not depend on where they differ. */
function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
