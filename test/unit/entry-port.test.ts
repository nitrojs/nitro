import type { Nitro } from "nitro/types";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { stripAnsi } from "consola/utils";
import { getRandomPort } from "get-port-please";
import { createHooks } from "hookable";
import { join } from "pathe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEntryPortListener } from "../../src/cli/_port.ts";

const pkgDir = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(pkgDir, "src/cli/index.ts");

const hasOpenSSL = (() => {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("createEntryPortListener", () => {
  function setup() {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const listen = vi.fn();
    const onEntryPort = createEntryPortListener(
      { logger, hooks: createHooks() } as unknown as Nitro,
      listen
    );
    return { logger, listen, onEntryPort };
  }

  it.each([
    [4000, 4000],
    ["4000", 4000],
    [0, 0],
    [undefined, undefined],
  ])("listens on %j", (value, port) => {
    const { logger, listen, onEntryPort } = setup();
    onEntryPort(value);
    expect(listen.mock.calls).toEqual([[port]]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, 70_000, -1, "", "abc"])("ignores the invalid port %j", (value) => {
    const { logger, listen, onEntryPort } = setup();
    onEntryPort(value);
    expect(listen.mock.calls).toEqual([[undefined]]);
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("listens once and tells when the port changes", () => {
    const { logger, listen, onEntryPort } = setup();
    onEntryPort(4000);
    onEntryPort(4000);
    onEntryPort(undefined);
    expect(logger.info).not.toHaveBeenCalled();
    onEntryPort(4001);
    onEntryPort(4001);
    onEntryPort(4000);
    expect(logger.info).toHaveBeenCalledOnce();
    expect(listen).toHaveBeenCalledOnce();
  });
});

describe("server entry port", { timeout: 60_000 }, () => {
  let rootDir: string;
  let child: ChildProcess | undefined;
  let output: string;

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), "nitro-entry-port-")));
    await mkdir(join(rootDir, "node_modules"));
    await symlink(pkgDir, join(rootDir, "node_modules/nitro"), "junction");
    await writeFile(join(rootDir, "nitro.config.mjs"), `export default { serverDir: "./" };`);
    // Computed, so only known at runtime
    await writeFile(
      join(rootDir, "server.ts"),
      `import { defineServerEntry } from "nitro";
      export default defineServerEntry({
        port: Number(process.env.TEST_ENTRY_PORT),
        fetch: () => new Response("from entry"),
      });`
    );
  });

  afterEach(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child!.once("exit", resolve));
      child.kill("SIGKILL");
      await exited;
    }
    child = undefined;
    await rm(rootDir, { recursive: true, force: true });
  });

  /** Run a command until it prints its URL (or exits), and return the port it listens on. */
  function run(args: string[], env: Record<string, string>): Promise<string | undefined> {
    const {
      PORT: _port,
      NITRO_PORT: _nitroPort,
      HOST: _host,
      NITRO_HOST: _nitroHost,
      TEST: _test,
      ...baseEnv
    } = process.env;
    child = spawn(process.execPath, [cli, ...args, "--dir", rootDir], {
      env: { ...baseEnv, NODE_ENV: "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return new Promise((resolve, reject) => {
      output = "";
      const onData = (data: Buffer) => {
        output += stripAnsi(data.toString());
        // The default port may be taken by another process
        if (/EADDRINUSE.*:3000/.test(output)) {
          resolve("3000");
        }
        const port = /(?:Local|Listening on):\s+https?:\/\/[^/\s]+:(\d+)\//.exec(output)?.[1];
        if (port) {
          resolve(port);
        }
      };
      child!.stdout!.on("data", onData);
      child!.stderr!.on("data", onData);
      child!.once("exit", (code) =>
        code === 0 ? resolve(undefined) : reject(new Error(`exit code ${code}\n${output}`))
      );
    });
  }

  it.each([
    ["dev", ["dev", "--host", "127.0.0.1"]],
    ["serve --dev", ["serve", "--dev", "--host", "127.0.0.1"]],
    ["serve", ["serve", "--host", "127.0.0.1"]],
  ])("nitro %s", async (_name, args) => {
    const port = String(await getRandomPort());
    expect(await run(args, { TEST_ENTRY_PORT: port })).toBe(port);
    const res = await fetch(`http://127.0.0.1:${port}/`);
    expect(await res.text()).toBe("from entry");
  });

  // The miniflare runner is ready before it passes on the messages of the entry
  it("nitro dev: with the miniflare runner", async () => {
    for (const dep of ["miniflare", "wrangler"]) {
      await symlink(
        await realpath(join(pkgDir, "node_modules", dep)),
        join(rootDir, "node_modules", dep),
        "junction"
      );
    }
    const [port, entryPort] = [String(await getRandomPort()), String(await getRandomPort())];
    await writeFile(
      join(rootDir, "server.ts"),
      `export default { port: ${entryPort}, fetch: () => new Response("from entry") };`
    );
    const env = { NITRO_PRESET: "cloudflare-module", PORT: port };
    expect(await run(["dev"], env)).toBe(entryPort);
  });

  it("nitro dev: tells when it waits for the entry", async () => {
    await writeFile(
      join(rootDir, "server.ts"),
      `await new Promise((resolve) => setTimeout(resolve, 60_000)); export default {};`
    );
    run(["dev"], {}).catch(() => {});
    await vi.waitFor(() => expect(output).toContain("Waiting for the server entry"), 15_000);
  });

  it("nitro dev: `devServer.port: 0` listens on a random port", async () => {
    await writeFile(
      join(rootDir, "nitro.config.mjs"),
      `export default { serverDir: "./", devServer: { port: 0 } };`
    );
    const entryPort = String(await getRandomPort());
    const port = await run(["dev"], { TEST_ENTRY_PORT: entryPort });
    expect(port).not.toBe(entryPort);
    expect(port).not.toBe("3000");
  });

  it.each(["dev", "serve", "preview"])("nitro %s: ignores an invalid port", async (command) => {
    if (command === "preview") {
      await run(["build"], {});
    }
    // `TEST_ENTRY_PORT` is not set: the port is `NaN`
    expect(await run([command], {})).toBe("3000");
    expect(output).toContain("Ignoring the invalid");
  });

  it.skipIf(!hasOpenSSL)(
    "nitro serve: NITRO_SSL_CERT and NITRO_SSL_KEY win over the entry",
    async () => {
      const [cert, key] = [join(rootDir, "cert.pem"), join(rootDir, "key.pem")];
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-subj",
          "/CN=localhost",
          "-days",
          "1",
          "-keyout",
          key,
          "-out",
          cert,
        ],
        { stdio: "ignore", env: { ...process.env, MSYS_NO_PATHCONV: "1" } }
      );
      await writeFile(
        join(rootDir, "server.ts"),
        `export default { port: 0, tls: { cert: "./missing.pem", key: "./missing.pem" } };`
      );
      await run(["serve"], {
        NITRO_SSL_CERT: await readFile(cert, "utf8"),
        NITRO_SSL_KEY: await readFile(key, "utf8"),
      });
      expect(output).toContain("https://");
    }
  );

  it.each(["3.5", '" "'])("nitro serve: ignores the port %s", async (port) => {
    await writeFile(join(rootDir, "server.ts"), `export default { port: ${port} };`);
    expect(await run(["serve"], {})).toBe("3000");
  });

  it("nitro fetch: does not use the listener options of the entry", async () => {
    await writeFile(
      join(rootDir, "server.ts"),
      `export default {
        tls: { cert: "./missing.pem", key: "./missing.pem" },
        fetch: () => new Response("from entry"),
      };`
    );
    await run(["fetch", "/"], { NITRO_SSL_CERT: "invalid", NITRO_SSL_KEY: "invalid" });
    expect(output).toContain("from entry");
  });

  it("nitro preview: NITRO_PORT without a server in the build", async () => {
    await run(["build"], { NITRO_PRESET: "standard" });
    const port = String(await getRandomPort());
    expect(await run(["preview"], { NITRO_PORT: port })).toBe(port);
  });

  it("nitro serve: with async build plugins (Node.js worker)", async () => {
    await writeFile(
      join(rootDir, "nitro.config.mjs"),
      `export default { serverDir: "./", buildPlugins: [{ name: "test", transform: async () => {} }] };`
    );
    const port = String(await getRandomPort());
    expect(await run(["serve"], { TEST_ENTRY_PORT: port })).toBe(port);
  });

  it("nitro serve: applies the hostname of the entry", async () => {
    await writeFile(
      join(rootDir, "server.ts"),
      `export default { port: 0, hostname: "127.0.0.1", fetch: () => new Response("from entry") };`
    );
    await run(["serve"], {});
    expect(output).toContain("http://127.0.0.1:");
    expect(output).not.toContain("all interfaces");
  });

  it.each(["dev", "serve"])("nitro %s: NITRO_PORT wins over the entry", async (command) => {
    const [port, entryPort] = [String(await getRandomPort()), String(await getRandomPort())];
    expect(await run([command], { TEST_ENTRY_PORT: entryPort, NITRO_PORT: port })).toBe(port);
  });

  it.each(["dev", "serve"])("nitro %s: PORT is used after the entry", async (command) => {
    const [port, entryPort] = [String(await getRandomPort()), String(await getRandomPort())];
    expect(await run([command], { TEST_ENTRY_PORT: entryPort, PORT: port })).toBe(entryPort);
    child!.kill("SIGKILL");
    await writeFile(join(rootDir, "server.ts"), `export default { fetch: () => new Response() };`);
    expect(await run([command], { PORT: port })).toBe(port);
  });

  it.each(["dev", "serve"])("nitro %s: ignores empty env variables", async (command) => {
    const emptyEnv = { PORT: "", NITRO_PORT: "", HOST: "", NITRO_HOST: "" };
    const port = String(await getRandomPort());
    expect(await run([command], { ...emptyEnv, TEST_ENTRY_PORT: port })).toBe(port);
    child!.kill("SIGKILL");
    await writeFile(join(rootDir, "server.ts"), `console.log("startup");`);
    expect(await run([command], emptyEnv)).toBe("3000");
  });

  it.each(["dev", "serve"])("nitro %s: --port wins over the entry", async (command) => {
    const [port, entryPort] = [String(await getRandomPort()), String(await getRandomPort())];
    expect(await run([command, "--port", port], { TEST_ENTRY_PORT: entryPort })).toBe(port);
  });

  it.each([
    ["the build fails", `export default {`],
    ["the worker crashes", `throw new Error("boom"); export default {};`],
  ])("nitro dev: listens on the default port when %s", async (_name, code) => {
    await writeFile(join(rootDir, "server.ts"), code);
    expect(await run(["dev"], {})).toBe("3000");
  });

  it("nitro preview", async () => {
    await run(["build"], {});
    const [port, entryPort] = [String(await getRandomPort()), String(await getRandomPort())];
    expect(await run(["preview"], { TEST_ENTRY_PORT: entryPort })).toBe(entryPort);
    const res = await fetch(`http://127.0.0.1:${entryPort}/`);
    expect(await res.text()).toBe("from entry");
    child!.kill("SIGKILL");
    expect(await run(["preview", "--port", port], { TEST_ENTRY_PORT: entryPort })).toBe(port);
    child!.kill("SIGKILL");
    expect(await run(["preview"], { TEST_ENTRY_PORT: entryPort, PORT: "" })).toBe(entryPort);
  });
});
