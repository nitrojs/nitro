import type { EnvRunner, UpgradeContext } from "env-runner";
import { handleSocketErrors } from "./_socket.ts";

/**
 * Header and IPC event of the worker secret of the `miniflare` runner (see
 * `src/runtime/internal/dev-worker-secret.ts`). The workers of the other runners only answer their
 * runner already (env-runner adds its own token to what it sends them).
 */
export const WORKER_SECRET_HEADER = "x-nitro-worker-secret";
const WORKER_SECRET_EVENT = "nitro:worker-secret";

/** env-runner's `kProxyHeaders`: headers for a connection made to the worker directly. */
const kProxyHeaders = Symbol.for("env-runner.proxyHeaders");

type ProxyHeadersRunner = EnvRunner & {
  [kProxyHeaders]?: (clientIp?: string) => Record<string, string> | undefined;
};

// The worker announces its secret before its address, so this is only reached by a worker that
// closed or never announced it (requests then fail instead of reaching it without the secret).
const SECRET_TIMEOUT = 10_000;

/**
 * Make every request and WebSocket upgrade sent through the `miniflare` runner carry the secret
 * its worker announced, which the worker requires. Call it right after creating the runner.
 */
export function attachWorkerSecret(runner: EnvRunner): EnvRunner {
  let known: string | undefined;
  let resolveSecret: (secret: string | undefined) => void;
  const secret = new Promise<string | undefined>((resolve) => (resolveSecret = resolve));
  const listener = (message: any) => {
    if (message?.type === WORKER_SECRET_EVENT && typeof message.secret === "string") {
      runner.offMessage(listener);
      known = message.secret;
      resolveSecret(message.secret);
    }
  };
  runner.onMessage(listener);

  const waitForSecret = async () => {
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

  (runner as ProxyHeadersRunner)[kProxyHeaders] = () =>
    known ? { [WORKER_SECRET_HEADER]: known } : undefined;

  return runner;
}

/**
 * Headers the worker of `runner` (or of a `RunnerManager`, its active runner) requires on a
 * connection made to it directly (Bun and Deno WebSockets): the token of its runner and the
 * client address, or its secret with the `miniflare` runner.
 */
export function workerProxyHeaders(
  runner: EnvRunner,
  clientIp?: string
): Record<string, string> | undefined {
  return (runner as ProxyHeadersRunner)[kProxyHeaders]?.(clientIp);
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
