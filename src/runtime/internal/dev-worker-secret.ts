/**
 * The dev worker only answers its dev server: each worker creates a secret, sends it to the dev
 * server over IPC (`ipc.onOpen`, before the worker reports its address), and the dev server adds it
 * to every request and WebSocket upgrade it forwards (see `src/dev/_worker-secret.ts`).
 *
 * The Vite dev worker (`vite/dev-worker.mjs`) applies the same check. When the dev server does not
 * listen, `nitro task` reaches the task routes of the worker with a local token instead, which the
 * dev server confirms over IPC (`verifyTaskRequest`).
 */

export const WORKER_SECRET_HEADER = "x-nitro-worker-secret";

export const WORKER_SECRET_EVENT = "nitro:worker-secret";

/** Header of the short-lived local token of `nitro task` (see `src/task.ts`). */
export const LOCAL_TOKEN_HEADER = "x-nitro-dev-token";

/** IPC events to ask the dev server whether a local token is valid, and its answer. */
export const TASK_ACCESS_EVENT = "nitro:task-access";
export const TASK_ACCESS_RESULT_EVENT = "nitro:task-access-result";

const secretKey = Symbol.for("nitro.dev.workerSecret");
const ipcKey = Symbol.for("nitro.dev.workerIPC");

const TASK_ROUTE_RE = /^\/_nitro\/tasks(\/[^/]+)?\/?$/;
const MAX_CHECKS = 16;
const CHECK_TIMEOUT = 5000;

interface WorkerIPC {
  sendMessage?: (message: unknown) => void;
  pending: Map<number, (allowed: boolean) => void>;
  nextId: number;
}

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
  workerIPC().sendMessage = sendMessage;
  sendMessage({ type: WORKER_SECRET_EVENT, secret: workerSecret(true) });
}

/** Handle the answers of the dev server (from `ipc.onMessage`). */
export function onWorkerMessage(message: unknown): void {
  const data = message as { type?: unknown; id?: unknown; allowed?: unknown } | undefined;
  if (data?.type === TASK_ACCESS_RESULT_EVENT && typeof data.id === "number") {
    workerIPC().pending.get(data.id)?.(data.allowed === true);
  }
}

/**
 * Check a request of `nitro task`, which reaches the worker directly when the dev server does not
 * listen (embedded in another server): task routes only, with a local token that the dev server
 * confirms over IPC. No answer in time refuses it.
 *
 * @returns The request to handle (without the token), or `undefined`.
 */
export async function verifyTaskRequest<T extends Request>(
  req: T,
  opts: { baseURL?: string } = {}
): Promise<T | undefined> {
  const token = req.headers.get(LOCAL_TOKEN_HEADER);
  const base = (opts.baseURL || "/").replace(/\/+$/, "");
  const { pathname } = new URL(req.url);
  const match = pathname.startsWith(`${base}/`)
    ? TASK_ROUTE_RE.exec(pathname.slice(base.length))
    : null;
  const allowedRoute =
    !!match && (match[1] ? req.method === "POST" : req.method === "GET" || req.method === "HEAD");
  // Browsers send these: tasks only run for the CLI
  const browser = req.headers.has("origin") || req.headers.has("sec-fetch-site");
  if (!token || token.length > 128 || !allowedRoute || browser) {
    return undefined;
  }
  if (!(await askDevServer(token))) {
    return undefined;
  }
  return withoutHeader(req, LOCAL_TOKEN_HEADER);
}

/**
 * Check that a request comes from the dev server and remove the secret from it.
 *
 * @returns The request to handle, or `undefined` when it does not carry the secret of this worker.
 */
export function verifyWorkerRequest<T extends Request>(req: T): T | undefined {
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

function askDevServer(token: string): Promise<boolean> {
  const ipc = workerIPC();
  if (!ipc.sendMessage || ipc.pending.size >= MAX_CHECKS) {
    return Promise.resolve(false);
  }
  const id = ipc.nextId++;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => done(false), CHECK_TIMEOUT);
    const done = (allowed: boolean) => {
      clearTimeout(timer);
      ipc.pending.delete(id);
      resolve(allowed);
    };
    ipc.pending.set(id, done);
    try {
      ipc.sendMessage!({ type: TASK_ACCESS_EVENT, id, token });
    } catch {
      done(false);
    }
  });
}

/** IPC state of this worker, kept across entry reloads (`ipc.onOpen` runs once). */
function workerIPC(): WorkerIPC {
  const store = globalThis as Record<symbol, WorkerIPC | undefined>;
  return (store[ipcKey] ??= { pending: new Map(), nextId: 1 });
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
