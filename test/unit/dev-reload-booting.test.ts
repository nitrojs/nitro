import type { Nitro, NitroConfig } from "nitro/types";
import { createHooks } from "hookable";
import { describe, expect, it, vi } from "vitest";

const runners = vi.hoisted(() => [] as BootingRunner[]);

vi.mock("env-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("env-runner")>()),
  loadRunner: async () => {
    const runner = new BootingRunner(runners.length);
    runners.push(runner);
    return runner;
  },
}));

vi.mock("../../src/build/info.ts", () => ({
  writeDevBuildInfo: async () => {},
}));

const { createDevServer } = await import("../../src/dev/server.ts");

describe("dev server reload of a booting worker", () => {
  it.each([false, true])(
    "serves an in-flight request with the next worker (next worker ready first: %s)",
    async (nextReadyFirst) => {
      runners.length = 0;
      const { nitro, devServer } = createServer();
      await nitro.hooks.callHook("dev:reload");
      const res = devServer.fetch(new Request("http://localhost/"));
      await vi.waitFor(() => expect(runners[0]?.fetches).toBe(1));

      // A rebuild replaces the worker before it is ready
      await nitro.hooks.callHook("dev:reload");
      await vi.waitFor(() => expect(runners).toHaveLength(2));
      expect(runners[0]!.closed).toBe(true);
      // The closed worker answers once it polls for its address, before or after the next one is ready
      if (nextReadyFirst) {
        runners[1]!.boot();
        runners[0]!.poll();
      } else {
        runners[0]!.poll();
        await vi.waitFor(() => expect(runners[1]!.fetches).toBe(1));
        runners[1]!.boot();
      }

      const response = await res;
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("runner 1");
      await devServer.close();
    }
  );

  it("waits for a worker still booting after its own address wait", async () => {
    runners.length = 0;
    const { nitro, devServer } = createServer();
    await nitro.hooks.callHook("dev:reload");
    const res = devServer.fetch(new Request("http://localhost/"));
    await vi.waitFor(() => expect(runners[0]?.fetches).toBe(1));

    runners[0]!.giveUp();
    await new Promise((resolve) => setTimeout(resolve, 10));
    runners[0]!.boot();

    const response = await res;
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("runner 0");
    expect(runners).toHaveLength(1);
    await devServer.close();
  });

  it("keeps a 503 of the app when a reload drains its ready worker", async () => {
    runners.length = 0;
    const { nitro, devServer } = createServer({ drain: true });
    await nitro.hooks.callHook("dev:reload");
    await vi.waitFor(() => expect(runners).toHaveLength(1));
    runners[0]!.boot();
    runners[0]!.status = 503;
    let respond!: () => void;
    runners[0]!.hold = new Promise<void>((resolve) => (respond = resolve));
    const res = devServer.fetch(new Request("http://localhost/"));
    await vi.waitFor(() => expect(runners[0]?.fetches).toBe(1));

    await nitro.hooks.callHook("dev:reload");
    await vi.waitFor(() => expect(runners).toHaveLength(2));
    runners[1]!.boot();
    respond();

    const response = await res;
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("runner 0");
    expect(runners[1]!.fetches).toBe(0);
    await devServer.close();
  });

  it("keeps a 503 of the app when the worker booted after the request was sent", async () => {
    runners.length = 0;
    const { nitro, devServer } = createServer({ drain: true });
    await nitro.hooks.callHook("dev:reload");
    await vi.waitFor(() => expect(runners).toHaveLength(1));
    runners[0]!.status = 503;
    let respond!: () => void;
    runners[0]!.hold = new Promise<void>((resolve) => (respond = resolve));
    const res = devServer.fetch(new Request("http://localhost/", { method: "POST" }));
    await vi.waitFor(() => expect(runners[0]?.fetches).toBe(1));
    runners[0]!.boot();

    await nitro.hooks.callHook("dev:reload");
    await vi.waitFor(() => expect(runners).toHaveLength(2));
    runners[1]!.boot();
    respond();

    const response = await res;
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("runner 0");
    expect(runners[1]!.fetches).toBe(0);
    await devServer.close();
  });
});

function createServer(devServer: NitroConfig["devServer"] = {}) {
  const nitro = {
    logger: { info() {}, warn() {}, error() {} },
    hooks: createHooks(),
    options: {
      rootDir: "/app/",
      buildDir: "/app/.nitro/",
      baseURL: "/",
      output: { dir: "/app/.output", serverDir: "server" },
      devServer: { watch: [], devtoolsJson: false, runner: "node-worker", ...devServer },
      devHandlers: [],
      publicAssets: [],
      devProxy: {},
    },
  } as unknown as Nitro;
  return { nitro, devServer: createDevServer(nitro) };
}

/** Like the env-runner runners: requests wait for the worker address, or get a 503 once closed (on the next poll). */
class BootingRunner {
  closed = false;
  address?: { host: string; port: number };
  fetches = 0;
  status = 200;
  hold?: Promise<void>;
  #boot!: () => void;
  #booted = new Promise<void>((resolve) => (this.#boot = resolve));
  #listeners = new Set<(message: unknown) => void>();

  readonly id: number;

  constructor(id: number) {
    this.id = id;
  }

  get ready() {
    return !this.closed && !!this.address;
  }

  poll() {
    this.#boot();
  }

  /** Answers the pending requests with a 503 while still booting, like an exhausted address wait. */
  giveUp() {
    this.#boot();
    this.#booted = new Promise<void>((resolve) => (this.#boot = resolve));
  }

  boot() {
    this.address = { host: "127.0.0.1", port: 1 };
    for (const listener of this.#listeners) {
      listener({ address: this.address });
    }
    this.#boot();
  }

  fetch = async () => {
    this.fetches++;
    await this.#booted;
    if (!this.address) {
      return new Response("env runner is unavailable", { status: 503 });
    }
    await this.hold;
    return new Response(`runner ${this.id}`, { status: this.status });
  };

  // Workers announce their secret when their IPC opens, before they listen
  onMessage(listener: (message: unknown) => void) {
    this.#listeners.add(listener);
    listener({ type: "nitro:worker-secret", secret: `secret ${this.id}` });
  }

  async waitForReady() {
    await this.#booted;
  }

  offMessage(listener: (message: unknown) => void) {
    this.#listeners.delete(listener);
  }

  sendMessage(message: any) {
    if (message?.event === "shutdown") {
      queueMicrotask(() => {
        for (const listener of this.#listeners) {
          listener({ event: "exit" });
        }
      });
    }
  }

  async close() {
    this.closed = true;
  }
}
