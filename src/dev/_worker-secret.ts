import type { EnvRunner, UpgradeContext } from "env-runner";
import type { ProxyAddr } from "httpxy";
import { handleSocketErrors } from "./_socket.ts";

/**
 * Header and IPC event of the worker secret (see `src/runtime/internal/dev-worker-secret.ts`).
 */
export const WORKER_SECRET_HEADER = "x-nitro-worker-secret";
const WORKER_SECRET_EVENT = "nitro:worker-secret";

// The worker announces its secret before its address, so this is only reached by a worker that
// closed or never announced it (requests then fail instead of reaching it without the secret).
const SECRET_TIMEOUT = 10_000;

const runnerSecrets = new WeakMap<EnvRunner, string>();

/**
 * Make every request and WebSocket upgrade sent through the runner carry the secret its worker
 * announced, which the worker requires. Call it right after creating the runner.
 */
export function attachWorkerSecret(runner: EnvRunner): EnvRunner {
  let resolveSecret: (secret: string | undefined) => void;
  const secret = new Promise<string | undefined>((resolve) => (resolveSecret = resolve));
  const listener = (message: any) => {
    if (message?.type === WORKER_SECRET_EVENT && typeof message.secret === "string") {
      runner.offMessage(listener);
      runnerSecrets.set(runner, message.secret);
      resolveSecret(message.secret);
    }
  };
  runner.onMessage(listener);

  const waitForSecret = async () => {
    const known = runnerSecrets.get(runner);
    if (known || runner.closed) {
      return known;
    }
    let clear = () => {};
    const timeout = new Promise<undefined>((resolve) => {
      const timer = setTimeout(resolve, SECRET_TIMEOUT);
      clear = () => clearTimeout(timer);
    });
    const closed = runner.waitForReady(SECRET_TIMEOUT).then(
      () => secret,
      () => undefined
    );
    try {
      return await Promise.race([secret, closed, timeout]);
    } finally {
      clear();
    }
  };

  const fetch = runner.fetch.bind(runner);
  runner.fetch = async (input, init) => {
    const value = await waitForSecret();
    if (!value) {
      return new Response("Dev worker is unavailable", { status: 503 });
    }
    const source = init?.headers ?? (input instanceof Request ? input.headers : undefined);
    const headers = new Headers(source);
    headers.set(WORKER_SECRET_HEADER, value);
    return fetch(input, { ...init, headers });
  };

  const upgrade = runner.upgrade?.bind(runner);
  if (upgrade) {
    runner.upgrade = (context: UpgradeContext) => {
      handleSocketErrors(context.node.socket);
      waitForSecret().then(
        (value) => {
          if (!value || context.node.socket.destroyed) {
            context.node.socket.destroy();
            return;
          }
          setNodeHeader(context.node.req, WORKER_SECRET_HEADER, value);
          upgrade(context);
        },
        () => context.node.socket.destroy()
      );
    };
  }

  return runner;
}

/** Secret of the worker listening at `addr`, for connections made to it directly (WebSockets). */
export function workerSecretOf(runner: EnvRunner | undefined, addr?: ProxyAddr) {
  if (runner && (!addr || runner.address === addr)) {
    return runnerSecrets.get(runner);
  }
}

function setNodeHeader(
  req: { headers: Record<string, unknown>; rawHeaders: string[] },
  name: string,
  value: string
) {
  req.headers[name] = value;
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    if (raw[i]!.toLowerCase() === name) {
      raw.splice(i, 2);
    }
  }
  raw.push(name, value);
}

/**
 * Answer the worker when it asks whether the local token of a `nitro task` request is valid (see
 * `verifyTaskRequest` in `src/runtime/internal/dev-worker-secret.ts`). Errors refuse it.
 */
export function answerTaskAccess(runner: EnvRunner, check: (token: string) => Promise<boolean>) {
  runner.onMessage((message: any) => {
    if (message?.type !== "nitro:task-access" || typeof message.id !== "number") {
      return;
    }
    const token = typeof message.token === "string" && message.token.length <= 128;
    (token ? check(message.token) : Promise.resolve(false))
      .catch(() => false)
      .then((allowed) => {
        if (!runner.closed) {
          runner.sendMessage({ type: "nitro:task-access-result", id: message.id, allowed });
        }
      })
      .catch(() => {});
  });
}
