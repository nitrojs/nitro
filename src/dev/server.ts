import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { FSWatcher } from "chokidar";
import type { ServerOptions, Server, ServerRequest } from "srvx";
import type { Hooks } from "crossws";
import type { ProxyAddr } from "httpxy";
import type {
  EnvRunner,
  EnvRunnerData,
  EnvRunnerPluginOption,
  RunnerMessageListener,
  RunnerRPCHooks,
} from "env-runner";
import type { RunnerName } from "env-runner";
import { RunnerManager, loadRunner } from "env-runner";
import type { Nitro, WorkerAddress } from "nitro/types";

import { HTTPError } from "h3";

import consola from "consola";
import { resolve } from "pathe";
import { serve } from "srvx";
import { debounce } from "perfect-debounce";
import { isTest, isCI } from "std-env";
import { NitroDevApp } from "./app.ts";
import { withDevErrorRecovery } from "./_error-recovery.ts";
import { createWatcher } from "../utils/watch.ts";
import { resolveRunnerDeps } from "./runner-deps.ts";
import { shutdownRunner } from "./shutdown.ts";
import { createWorkerWebSocketProxy } from "./_proxy.ts";
import { webSocketPlugin } from "./_ws.ts";
import { listenTasks } from "./_tasks.ts";
import { writeDevBuildInfo } from "../build/info.ts";
import type { DevAccessMode } from "./access/guard.ts";
import { accessPlugin, checkNodeUpgrade, guardFetch, requestGrant } from "./access/_server.ts";

// The messages of the entry can come after the address (miniflare runner)
const ENTRY_PORT_TIMEOUT = 1000;

export interface NitroDevServer {
  fetch: (req: Request) => Response | Promise<Response>;
  upgrade: (req: IncomingMessage, socket: Socket, head: any) => Promise<void>;
  listen: (opts?: Partial<Omit<ServerOptions, "fetch">>) => Server;
  reload: () => void;
  close: () => Promise<void>;
}

export interface CreateDevServerOptions {
  /**
   * How requests reach `fetch()` and `upgrade()` (requests to `listen()` servers are always
   * `listener` ones). With `embedded` (default), access protection is opt-in
   * (`devServer.accessControl`) and only internal routes are local-only.
   *
   * @internal
   */
  accessMode?: DevAccessMode;

  /**
   * Called when each worker starts with the `port` of the server entry, or with `undefined`
   * without one or when it is not known (failed build or worker).
   *
   * @internal
   */
  onEntryPort?: (port: number | string | undefined) => void;
}

export function createDevServer(nitro: Nitro, opts?: CreateDevServerOptions): NitroDevServer {
  return new DevServer(nitro, opts);
}

class DevServer extends NitroDevApp implements NitroDevServer, RunnerRPCHooks {
  #entry: string;
  #workerData: EnvRunnerData = {};
  #plugins?: EnvRunnerPluginOption[];
  #listeners: Server[] = [];
  #tasksListener?: Server;
  #devInfo: { workerAddress?: WorkerAddress; url?: string; tasksURL?: string } = {};
  #devInfoWrite: Promise<void> = Promise.resolve();
  #watcher?: FSWatcher;
  #manager: RunnerManager;
  #workerWebSocket: () => Promise<Partial<Hooks>>;
  #workerIdCtr: number = 0;
  #runner?: EnvRunner;
  #bootedRunners = new WeakSet<EnvRunner>();
  #runnerName?: RunnerName;
  #workerError?: unknown;
  #workerRetries: number = 0;
  #building?: boolean = true; // Assume initial build will start soon
  #buildError?: unknown;
  #reloadPromise?: Promise<void>;
  #shuttingDown: boolean = false;
  #closing: boolean = false;
  #accessMode: DevAccessMode;
  #onEntryPort?: CreateDevServerOptions["onEntryPort"];
  #appFetch: (req: Request) => Promise<Response>;

  constructor(nitro: Nitro, opts: CreateDevServerOptions = {}) {
    super(nitro, async (event) => {
      const req = event.req as Request;
      let waitedRunner: EnvRunner | undefined;
      while (true) {
        if (this.#building) {
          await this.#waitForBuild();
        }
        if (this.#reloadPromise) {
          await this.#reloadPromise;
        }
        if (this.#buildError) {
          return this.#generateError();
        }
        const runner = this.#runner;
        let response: Response;
        try {
          response = await this.#manager.fetch(req);
        } catch (error) {
          const pendingReload = this.#reloadPromise;
          // A closing worker can reset an idempotent request before the replacement takes over.
          if (
            pendingReload &&
            this.#runnerName !== "self" &&
            (req.method === "GET" || req.method === "HEAD") &&
            !req.bodyUsed &&
            !req.signal?.aborted &&
            isWorkerConnectionReset(error)
          ) {
            await pendingReload;
            if (req.signal?.aborted) {
              throw error;
            }
            continue;
          }
          throw error;
        }
        if (response.status === 503) {
          // A reload (e.g. a rebuild) closed the worker before it booted, so the app did not handle
          // the request (the next worker may already be ready), while a booted worker's 503 is the app's
          const retryable =
            !this.#bootedRunners.has(runner!) && !req.bodyUsed && !req.signal?.aborted;
          if (retryable && runner !== this.#runner) {
            await response.body?.cancel().catch(() => {});
            continue;
          }
          // The worker is still booting after the runner gave up waiting for its address (e.g. a slow miniflare start)
          if (retryable && runner && !runner.closed && waitedRunner !== runner) {
            waitedRunner = runner;
            await response.body?.cancel().catch(() => {});
            const ready = await this.#waitForBuild().then(
              () => true,
              () => false
            );
            if (ready) {
              continue;
            }
            return this.#generateError();
          }
          if (!this.#manager.ready) {
            await response.body?.cancel().catch(() => {});
            return this.#generateError();
          }
        }
        return response;
      }
    });

    // Bind all methods to `this`
    for (const key of Object.getOwnPropertyNames(DevServer.prototype)) {
      const value = (this as any)[key];
      if (typeof value === "function" && key !== "constructor") {
        (this as any)[key] = value.bind(this);
      }
    }

    // Open dev error pages wait for the next reload
    const appFetch = this.fetch;
    this.#appFetch = async (req) =>
      withDevErrorRecovery(req, await appFetch(req), {
        signal: this.reloadSignal,
        base: nitro.options.baseURL,
      });

    // Requests from other servers go through the access guard
    this.#accessMode = opts.accessMode || "embedded";
    this.#onEntryPort =
      opts.onEntryPort &&
      ((port) => {
        if (!this.#closing) {
          opts.onEntryPort!(port);
        }
      });
    this.fetch = (req) =>
      guardFetch(this.access, req as ServerRequest, this.#accessMode, () => this.#appFetch(req));

    // In-process requests (`nitro.fetch`) have no client to check
    nitro.fetch = this.#appFetch;

    this.#entry = resolve(nitro.options.output.dir, nitro.options.output.serverDir, "index.mjs");

    this.#manager = new RunnerManager();
    this.#workerWebSocket = createWorkerWebSocketProxy(
      async () => {
        if (this.#building) {
          await this.#waitForBuild();
        }
        if (this.#reloadPromise) {
          await this.#reloadPromise;
        }
        if (!this.#manager.ready) {
          await this.#waitForBuild();
        }
        return this.#manager.address;
      },
      // Bun/Deno bridged WebSockets keep a drained worker until they close
      {
        track: (addr) => trackRunnerExchange(this.#manager, addr),
        proxyHeaders: (clientIp) => this.#manager.proxyHeaders(clientIp),
      }
    );
    this.#manager.onReady(async (_runner, addr) => {
      this.#workerRetries = 0;
      this.#devInfo.workerAddress = addr;
      await this.#listenTasks();
      this.#writeDevInfo();
    });
    this.#manager.onClose((_runner, cause) => {
      if (this.#shuttingDown) {
        return;
      }
      this.#workerError = cause;
      this.#onEntryPort?.(undefined);
      if (this.#workerRetries++ < 3) {
        this.nitro.logger.info("Restarting dev worker...", cause ? `Cause: ${cause}` : "");
        // Open error pages are not reloaded, since the worker may crash again on each request
        this.#queueReload();
      } else {
        this.nitro.logger.error(
          "Dev worker failed after 3 retries.",
          cause ? `Last cause: ${cause}` : ""
        );
      }
    });

    nitro.hooks.hook("close", () => this.close());

    nitro.hooks.hook("dev:start", () => {
      this.#building = true;
      this.#buildError = undefined;
    });

    nitro.hooks.hook("dev:reload", (payload) => {
      this.#buildError = undefined;
      this.#building = false;
      if (payload?.entry) {
        this.#entry = payload.entry;
      }
      if (payload?.workerData) {
        this.#workerData = payload.workerData;
      }
      if (payload?.plugins) {
        this.#plugins = payload.plugins;
      }
      this.reload();
    });

    nitro.hooks.hook("dev:error", (cause: unknown) => {
      this.#buildError = cause;
      this.#building = false;
      this.#onEntryPort?.(undefined);
      this.reloadSignal.bump();
    });

    const devWatch = nitro.options.devServer.watch;
    if (devWatch && devWatch.length > 0) {
      const debouncedReload = debounce(() => this.reload());
      this.#watcher = createWatcher(nitro, devWatch, nitro.options.watchOptions);
      this.#watcher.on("add", debouncedReload).on("change", debouncedReload);
    }
  }

  // #region Public Methods

  async upgrade(req: IncomingMessage, socket: Socket, head: any) {
    if (await checkNodeUpgrade(this.access, req, socket, this.#accessMode)) {
      return this.#upgrade(req, socket, head);
    }
  }

  async #upgrade(req: IncomingMessage, socket: Socket, head: any) {
    if (this.proxyUpgrade(req, socket, head)) {
      return;
    }
    if (!this.#manager.upgrade) {
      throw new HTTPError({
        status: 501,
        statusText: "Worker does not support upgrades.",
      });
    }
    return this.#manager.upgrade({ node: { req, socket, head } });
  }

  /**
   * Runtime-agnostic alternative to {@link upgrade}: resolve `crossws` hooks proxying a WebSocket
   * upgrade request to a matching `devProxy` rule or to the dev worker.
   */
  async resolveWebSocketHooks(req: Request): Promise<Partial<Hooks>> {
    const hooks = await (this.resolveWebSocketProxy(req) || this.#workerWebSocket());
    // Revoking the approval of the device closes the WebSocket
    const grant = requestGrant(req);
    if (!grant) {
      return hooks;
    }
    const untrack = new WeakMap<object, () => void>();
    return {
      ...hooks,
      open: (peer) => {
        untrack.set(
          peer,
          this.access.state.grants.track(grant, () => peer.close(1008))
        );
        return hooks.open?.(peer);
      },
      close: (peer, details) => {
        untrack.get(peer)?.();
        return hooks.close?.(peer, details);
      },
    };
  }

  /** Listen for requests. Only trusted clients reach the app (see `devServer.accessControl`). */
  listen(opts?: Partial<Omit<ServerOptions, "fetch">>): Server {
    const server = serve({
      ...opts,
      fetch: this.#appFetch,
      gracefulShutdown: false,
      plugins: [
        ...(opts?.plugins || []),
        webSocketPlugin(this.resolveWebSocketHooks),
        // Runs first (plugins add their middleware in front)
        accessPlugin(this.access, "listener"),
      ],
    });
    this.#listeners.push(server);
    this.access.start();
    server.ready().then(
      () => {
        if (!this.#devInfo.url && server.url) {
          this.#devInfo.url = server.url;
          this.#writeDevInfo();
        }
      },
      () => {}
    );
    if (server.node?.server) {
      server.node.server.on("upgrade", (req, sock, head) => {
        checkNodeUpgrade(this.access, req, sock, "listener")
          .then((allowed) => {
            if (allowed) {
              return this.#upgrade(req, sock as Socket, head);
            }
          })
          .catch(() => sock.destroy());
      });
    }
    return server;
  }

  async close() {
    this.#closing = true;
    this.reloadSignal.close();
    await this.#reloadPromise?.catch(() => {});
    // With drain, the manager shuts the active and draining workers down gracefully
    const drain = this.nitro.options.devServer.drain;
    if (!drain) {
      await this.#shutdownWorker();
    }
    await Promise.all(
      [
        Promise.all([...this.#listeners, this.#tasksListener].map((l) => l?.close())).then(() => {
          this.#listeners = [];
          this.#tasksListener = undefined;
        }),
        drain ? this.#manager.shutdown() : this.#manager.close(),
        Promise.resolve(this.#watcher?.close()).then(() => {
          this.#watcher = undefined;
        }),
      ].map((p) =>
        p.catch((error) => {
          consola.error(error);
        })
      )
    );
    // Do not write to the project after closing
    await this.#devInfoWrite;
  }

  reload() {
    this.#queueReload()
      ?.catch(() => {})
      .finally(() => this.reloadSignal.bump());
  }

  #queueReload(): Promise<void> | undefined {
    if (this.#closing) {
      return;
    }
    const nextReload = (this.#reloadPromise ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.#reload());
    const trackedReload = nextReload.finally(() => {
      if (this.#reloadPromise === trackedReload) {
        this.#reloadPromise = undefined;
      }
    });
    this.#reloadPromise = trackedReload;
    return trackedReload;
  }

  async #reload() {
    const drain = this.nitro.options.devServer.drain;
    // A drained worker is shut down by the manager once its requests settle
    if (!drain) {
      await this.#shutdownWorker();
    }
    const runnerName = (this.nitro.options.devServer.runner ||
      process.env.NITRO_DEV_RUNNER ||
      "node-worker") as RunnerName;
    this.#runnerName = runnerName;
    const { plugins: runnerPlugins = [], ...runnerDeps } = await resolveRunnerDeps(
      this.nitro,
      runnerName
    );
    const plugins = [...runnerPlugins, ...(this.#plugins || [])];
    const runner = await loadRunner(runnerName, {
      ...runnerDeps,
      name: `Nitro_${this.#workerIdCtr++}`,
      data: { entry: this.#entry, ...this.#workerData },
      plugins: plugins.length > 0 ? plugins : undefined,
    });
    let entryPortKnown = false;
    runner.onMessage((message: any) => {
      if (message?.event === "server-options") {
        entryPortKnown = true;
        this.#onEntryPort?.(message.port);
      }
      if (message?.address) {
        // A custom `entry` does not report its options
        if (this.#onEntryPort && !entryPortKnown) {
          setTimeout(() => {
            if (!entryPortKnown && this.#runner === runner) {
              this.#onEntryPort?.(undefined);
            }
          }, ENTRY_PORT_TIMEOUT);
        }
        this.#bootedRunners.add(runner);
      }
    });
    this.#runner = runner;
    await this.#manager.reload(runner, { drain });
  }

  sendMessage(message: unknown) {
    this.#manager.sendMessage(message);
  }

  onMessage(listener: RunnerMessageListener) {
    this.#manager.onMessage(listener);
  }

  offMessage(listener: RunnerMessageListener) {
    this.#manager.offMessage(listener);
  }

  // #endregion

  // #region Private Methods

  async #shutdownWorker() {
    // The miniflare runner runs the same handshake itself when it is disposed
    if (!this.#manager.ready || this.#runnerName === "miniflare") {
      return;
    }
    this.#shuttingDown = true;
    try {
      await shutdownRunner(this.#manager, { warn: (message) => this.nitro.logger.warn(message) });
    } finally {
      this.#shuttingDown = false;
    }
  }

  /** Without a listener with a URL (none, or a unix socket), `nitro task` reaches the dev server on a loopback port. */
  async #listenTasks() {
    if (this.#tasksListener || this.#closing || !this.nitro.options.experimental?.tasks) {
      return;
    }
    await Promise.allSettled(this.#listeners.map((listener) => listener.ready()));
    if (
      this.#tasksListener ||
      this.#closing ||
      // Listens once the port of the server entry is known
      (this.#onEntryPort && this.#listeners.length === 0) ||
      this.#listeners.some((l) => URL.canParse(l.url || ""))
    ) {
      return;
    }
    this.#tasksListener = listenTasks(this.access, this.fetch);
    try {
      await this.#tasksListener.ready();
      this.#devInfo.tasksURL = this.#tasksListener.url;
    } catch (error) {
      this.nitro.logger.warn(
        `\`nitro task\` cannot reach the dev server: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /** Point CLI commands (`nitro task`, `nitro fetch`) to this dev server. */
  #writeDevInfo() {
    if (this.#closing) {
      return;
    }
    // One write at a time, so that an earlier one does not finish last
    this.#devInfoWrite = this.#devInfoWrite
      .then(() => writeDevBuildInfo(this.nitro, this.#devInfo))
      .catch((error) => {
        this.nitro.logger.warn(
          `Failed to write dev build info: ${error instanceof Error ? error.message : String(error)}`
        );
      });
  }

  async #waitForBuild() {
    const timeout = isTest || isCI ? 60_000 : 6000;
    await this.#manager.waitForReady(timeout);
  }

  #generateError() {
    const error: any = this.#buildError || this.#workerError;
    if (error) {
      try {
        error.unhandled = false;
        let id = error.id || error.path;
        if (id) {
          const cause = (error as { errors?: any[] }).errors?.[0];
          const loc = error.location || error.loc || cause?.location || cause?.loc;
          if (loc) {
            id += `:${loc.line}:${loc.column}`;
          }
          error.stack = (error.stack || "").replace(/(^\s*at\s+.+)/m, `    at ${id}\n$1`);
        }
      } catch {
        // ignore
      }
      return new HTTPError(error);
    }

    return new Response(
      JSON.stringify(
        {
          error: "Dev server is unavailable.",
          hint: "Please reload the page and check the console for errors if the issue persists.",
        },
        null,
        2
      ),
      {
        status: 503,
        statusText: "Dev server is unavailable",
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          Refresh: "3",
        },
      }
    );
  }

  // #endregion
}

/**
 * Count a WebSocket as an exchange of the active runner, like `RunnerManager.wsSrvxPlugin()`
 * does, whose tracking isn't exposed otherwise.
 */
function trackRunnerExchange(manager: RunnerManager, addr: ProxyAddr) {
  const internal = manager as unknown as {
    _runner?: EnvRunner;
    _beginExchange?: (runner: EnvRunner) => () => void;
  };
  if (typeof internal._beginExchange !== "function") {
    return;
  }
  const runner = internal._runner;
  if (!runner || runner.address !== addr) {
    throw new Error("The dev worker changed before the WebSocket connected");
  }
  return internal._beginExchange(runner);
}

function isWorkerConnectionReset(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const fields = error as { code?: unknown; cause?: { code?: unknown } };
  return (
    fields.code === "ECONNRESET" ||
    fields.code === "UND_ERR_SOCKET" ||
    fields.cause?.code === "ECONNRESET" ||
    fields.cause?.code === "UND_ERR_SOCKET"
  );
}
