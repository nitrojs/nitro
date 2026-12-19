import { afterEach, describe, expect, test, vi } from "vitest";

const { importEntry, evaluatedModules } = vi.hoisted(() => ({
  importEntry: vi.fn(),
  evaluatedModules: {
    clear: vi.fn(),
    invalidateModule: vi.fn(),
    getModuleById: vi.fn((_id: string): any => undefined),
    getModulesByFile: vi.fn((_file: string): any => undefined),
  },
}));

// `vite` is resolved from the app: the generated entry injects the module runner (see
// `src/build/vite/_dev-worker.ts`).
const moduleRunner = {
  ESModulesEvaluator: class {},
  ModuleRunner: class {
    evaluatedModules = evaluatedModules;
    isClosed() {
      return false;
    }
    import(...args: unknown[]) {
      return importEntry(...args);
    }
  },
};

vi.mock("env-runner/vite", () => ({
  createViteTransport: vi.fn(() => ({})),
}));

const entry = (value: string) => ({
  default: { fetch: () => new Response(value) },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

// The worker only answers requests carrying the secret it announces to the dev server.
async function loadWorker() {
  const worker = await import("../../src/runtime/internal/vite/dev-worker.mjs");
  let secret = "";
  worker.ipc.onOpen({ sendMessage: (message: any) => (secret ||= message?.secret || "") });
  const fetch = (req: Request) => {
    const headers = new Headers(req.headers);
    headers.set("x-nitro-worker-secret", secret);
    return worker.fetch(new Request(req, { headers }));
  };
  return { ...worker, fetch, unverifiedFetch: worker.fetch };
}

async function createWorker() {
  importEntry.mockResolvedValueOnce(entry("v1"));
  const worker = await loadWorker();
  worker.setModuleRunner(moduleRunner);
  worker.ipc.onMessage({
    type: "custom",
    event: "nitro:vite-env",
    data: { name: "nitro", entry: "/entry.mjs" },
  });
  await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(1));
  // The initial load is not scoped to a file and drops the (empty) graph.
  evaluatedModules.clear.mockClear();
  evaluatedModules.invalidateModule.mockClear();
  return worker;
}

describe("Vite dev worker reloads", () => {
  afterEach(() => {
    evaluatedModules.getModulesByFile.mockReturnValue(undefined);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.resetModules();
    delete (globalThis as any).__nitro_vite_envs__;
  });

  test("only answers requests carrying the worker secret", async () => {
    const worker = await createWorker();
    const guessed = new Request("http://localhost", {
      headers: { "x-nitro-worker-secret": "guessed" },
    });
    expect((await worker.unverifiedFetch(new Request("http://localhost"))).status).toBe(403);
    expect((await worker.unverifiedFetch(guessed)).status).toBe(403);
    const res = await worker.fetch(new Request("http://localhost"));
    expect(await res.text()).toBe("v1");
  });

  test("waits for an in-flight reload before fetching", async () => {
    const worker = await createWorker();
    const reload = deferred<ReturnType<typeof entry>>();
    importEntry.mockReturnValueOnce(reload.promise);

    worker.ipc.onMessage({ type: "full-reload" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));

    const response = worker.fetch(new Request("http://localhost"));
    reload.resolve(entry("v2"));

    expect(await (await response).text()).toBe("v2");
  });

  test("serializes overlapping reloads", async () => {
    const worker = await createWorker();
    const olderReload = deferred<ReturnType<typeof entry>>();
    const newerReload = deferred<ReturnType<typeof entry>>();
    importEntry.mockReturnValueOnce(olderReload.promise).mockReturnValueOnce(newerReload.promise);

    worker.ipc.onMessage({ type: "full-reload" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));
    worker.ipc.onMessage({ type: "full-reload" });

    expect(importEntry).toHaveBeenCalledTimes(2);

    const response = worker.fetch(new Request("http://localhost"));
    olderReload.resolve(entry("v2"));
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(3));
    newerReload.resolve(entry("v3"));

    expect(await (await response).text()).toBe("v3");
    expect(await (await worker.fetch(new Request("http://localhost"))).text()).toBe("v3");
  });

  test("waits for a reload queued while fetch is pending", async () => {
    const worker = await createWorker();
    const activeReload = deferred<ReturnType<typeof entry>>();
    const queuedReload = deferred<ReturnType<typeof entry>>();
    importEntry.mockReturnValueOnce(activeReload.promise).mockReturnValueOnce(queuedReload.promise);

    worker.ipc.onMessage({ type: "full-reload" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));
    const response = worker.fetch(new Request("http://localhost"));

    worker.ipc.onMessage({ type: "full-reload" });
    activeReload.resolve(entry("v2"));
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(3));
    queuedReload.resolve(entry("v3"));

    expect(await (await response).text()).toBe("v3");
  });

  test("coalesces reloads queued behind an in-flight reload", async () => {
    const worker = await createWorker();
    const inFlight = deferred<ReturnType<typeof entry>>();
    const queued = deferred<ReturnType<typeof entry>>();
    importEntry.mockReturnValueOnce(inFlight.promise).mockReturnValueOnce(queued.promise);

    worker.ipc.onMessage({ type: "full-reload" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));

    worker.ipc.onMessage({ type: "full-reload" });
    worker.ipc.onMessage({ type: "full-reload" });
    worker.ipc.onMessage({ type: "full-reload" });

    const response = worker.fetch(new Request("http://localhost"));
    inFlight.resolve(entry("v2"));
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(3));
    queued.resolve(entry("v3"));

    expect(await (await response).text()).toBe("v3");
    expect(importEntry).toHaveBeenCalledTimes(3);
  });

  test("reloads only the environment a tagged full-reload came from", async () => {
    const worker = await createWorker();
    importEntry.mockResolvedValueOnce(entry("ssr-v1"));
    worker.ipc.onMessage({
      type: "custom",
      event: "nitro:vite-env",
      data: { name: "ssr", entry: "/ssr.mjs" },
    });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));

    importEntry.mockResolvedValueOnce(entry("ssr-v2"));
    worker.ipc.onMessage({ type: "full-reload", viteEnv: "ssr" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(3));
    expect(importEntry).toHaveBeenLastCalledWith("/ssr.mjs");

    const ssrRequest = new Request("http://localhost", { headers: { "x-vite-env": "ssr" } });
    expect(await (await worker.fetch(ssrRequest)).text()).toBe("ssr-v2");
    expect(await (await worker.fetch(new Request("http://localhost"))).text()).toBe("v1");
    expect(importEntry).toHaveBeenCalledTimes(3);
  });

  test("invalidates the changed file and its importers, not the whole graph", async () => {
    const worker = await createWorker();
    const dep = { id: "/dep.ts", importers: new Set(["/route.ts"]) };
    const route = { id: "/route.ts", importers: new Set<string>() };
    evaluatedModules.getModulesByFile.mockImplementation((file: string) =>
      file === "/dep.ts" ? new Set([dep]) : undefined
    );
    evaluatedModules.getModuleById.mockImplementation((id: string) =>
      id === "/route.ts" ? route : undefined
    );

    importEntry.mockResolvedValueOnce(entry("v2"));
    worker.ipc.onMessage({ type: "full-reload", viteEnv: "nitro", triggeredBy: "/dep.ts" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));

    expect(evaluatedModules.clear).not.toHaveBeenCalled();
    expect(evaluatedModules.invalidateModule).toHaveBeenCalledWith(dep);
    expect(evaluatedModules.invalidateModule).toHaveBeenCalledWith(route);
  });

  test("drops every evaluation when the reload is not scoped to a file", async () => {
    const worker = await createWorker();

    importEntry.mockResolvedValueOnce(entry("v2"));
    worker.ipc.onMessage({ type: "full-reload", viteEnv: "nitro" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));

    expect(evaluatedModules.clear).toHaveBeenCalledOnce();
  });

  test("invalidates every file collected while a reload was in flight", async () => {
    const worker = await createWorker();
    const first = { id: "/a.ts", importers: new Set<string>() };
    const second = { id: "/b.ts", importers: new Set<string>() };
    evaluatedModules.getModulesByFile.mockImplementation((file: string) =>
      file === "/a.ts" ? new Set([first]) : file === "/b.ts" ? new Set([second]) : undefined
    );

    const inFlight = deferred<ReturnType<typeof entry>>();
    importEntry.mockReturnValueOnce(inFlight.promise).mockResolvedValueOnce(entry("v3"));

    worker.ipc.onMessage({ type: "full-reload", viteEnv: "nitro", triggeredBy: "/a.ts" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));
    worker.ipc.onMessage({ type: "full-reload", viteEnv: "nitro", triggeredBy: "/b.ts" });
    inFlight.resolve(entry("v2"));

    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(3));
    expect(evaluatedModules.invalidateModule).toHaveBeenCalledWith(first);
    expect(evaluatedModules.invalidateModule).toHaveBeenCalledWith(second);
    expect(evaluatedModules.clear).not.toHaveBeenCalled();
  });

  test("falls back to the previous entry when a reload never settles", async () => {
    const worker = await createWorker();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    importEntry.mockReturnValueOnce(new Promise(() => {}));

    worker.ipc.onMessage({ type: "full-reload" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));

    vi.useFakeTimers();
    const response = worker.fetch(new Request("http://localhost"));
    await vi.advanceTimersByTimeAsync(119_999);
    expect(warnSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(await (await response).text()).toBe("v1");
    expect(warnSpy).toHaveBeenCalledOnce();
  });

  test("keeps waiting for a slow reload past 30s (#4687)", async () => {
    const worker = await createWorker();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const reload = deferred<ReturnType<typeof entry>>();
    importEntry.mockReturnValueOnce(reload.promise);

    worker.ipc.onMessage({ type: "full-reload" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));

    vi.useFakeTimers();
    const response = worker.fetch(new Request("http://localhost"));
    await vi.advanceTimersByTimeAsync(60_000);
    reload.resolve(entry("v2"));

    expect(await (await response).text()).toBe("v2");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test("uses the reload timeout passed to setReloadWaitTimeout", async () => {
    const worker = await createWorker();
    worker.setReloadWaitTimeout(5000);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    importEntry.mockReturnValueOnce(new Promise(() => {}));

    worker.ipc.onMessage({ type: "full-reload" });
    await vi.waitFor(() => expect(importEntry).toHaveBeenCalledTimes(2));

    vi.useFakeTimers();
    const response = worker.fetch(new Request("http://localhost"));
    await vi.advanceTimersByTimeAsync(5000);

    expect(await (await response).text()).toBe("v1");
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("within 5000ms"));
  });

  test("recovers after a failed reload", async () => {
    const worker = await createWorker();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    importEntry.mockRejectedValueOnce(new Error("reload failed"));

    worker.ipc.onMessage({ type: "full-reload" });
    const failedResponse = await worker.fetch(
      new Request("http://localhost", { headers: { accept: "application/json" } })
    );

    expect(failedResponse.status).toBe(500);
    expect(await failedResponse.json()).toMatchObject({ message: "reload failed" });

    importEntry.mockResolvedValueOnce(entry("v2"));
    worker.ipc.onMessage({ type: "full-reload" });

    expect(await (await worker.fetch(new Request("http://localhost"))).text()).toBe("v2");
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  // The registration arrives over IPC, which is not ordered with requests (workerd
  // dispatches them over HTTP and IPC over a WebSocket).
  test("waits for the environment to register before fetching", async () => {
    importEntry.mockResolvedValueOnce(entry("v1"));
    const worker = await loadWorker();
    worker.setModuleRunner(moduleRunner);

    const response = worker.fetch(new Request("http://localhost"));
    worker.ipc.onMessage({
      type: "custom",
      event: "nitro:vite-env",
      data: { name: "nitro", entry: "/entry.mjs" },
    });

    const res = await response;
    expect(await res.text()).toBe("v1");
    expect(res.status).toBe(200);
  });

  test("fails a request for an environment that never registers", async () => {
    const worker = await createWorker();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    vi.useFakeTimers();
    const response = worker.fetch(
      new Request("http://localhost", {
        headers: { accept: "application/json", "x-vite-env": "unknown" },
      })
    );
    await vi.advanceTimersByTimeAsync(30_000);

    const res = await response;
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ message: 'Unknown vite environment "unknown"' });
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
