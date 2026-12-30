import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { basename, join, normalize } from "pathe";
import type { ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { nitro } from "../../src/vite.ts";
import { publicAssetCase, scanDirCases, writeFiles } from "../unit/_scan-dirs.ts";
import type { Fetch } from "../unit/_scan-dirs.ts";

const { createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

describe("vite: scan dirs reload", { concurrent: false }, () => {
  let server: ViteDevServer;
  let fetchPath: Fetch;
  const tmpDir = fileURLToPath(new URL(".tmp", import.meta.url));
  let rootDir: string;

  beforeAll(async () => {
    mkdirSync(tmpDir, { recursive: true });
    rootDir = mkdtempSync(join(tmpDir, "scan-reload-"));
    writeFiles(rootDir, {
      "package.json": JSON.stringify({ type: "module" }),
      ...Object.assign(
        {},
        ...scanDirCases.map((c) => ({ ...c.files, ...(c.existing && { [c.file]: c.contents }) }))
      ),
    });
    server = await createServer({
      root: rootDir,
      configFile: false,
      logLevel: "warn",
      plugins: [nitro({ serverDir: "./", scanDirs: ["layer"], experimental: { tasks: true } })],
    });
    await server.listen("0" as unknown as number);
    const addr = server.httpServer?.address() as { port: number; address: string; family: string };
    const serverURL = `http://${addr.family === "IPv6" ? `[${addr.address}]` : addr.address}:${addr.port}`;
    fetchPath = (path, init) => fetch(serverURL + path, init);
  }, 30_000);

  afterAll(async () => {
    await server?.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  test.each(scanDirCases)("picks up added, removed and re-added files in `$dir/`", async (c) => {
    const expectState = async (expected: unknown) => {
      const deadline = Date.now() + 10_000;
      let state = await c.observe(fetchPath);
      while (!isDeepStrictEqual(state, expected) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        state = await c.observe(fetchPath);
      }
      expect(state).toEqual(expected);
    };

    if (c.existing) {
      await expectState(c.added);
      rmSync(join(rootDir, c.remove ?? c.file), { recursive: true });
    }
    await expectState(c.removed);

    writeFiles(rootDir, { [c.file]: c.contents });
    await expectState(c.added);

    rmSync(join(rootDir, c.remove ?? c.file), { recursive: true });
    await expectState(c.removed);

    writeFiles(rootDir, { [c.file]: c.contents });
    await expectState(c.added);

    rmSync(join(rootDir, c.remove ?? c.file), { recursive: true });
    await expectState(c.removed);
  });
});

describe("vite: deleted public asset", () => {
  let server: ViteDevServer;
  let fetchPath: Fetch;
  const tmpDir = fileURLToPath(new URL(".tmp", import.meta.url));
  let rootDir: string;

  beforeAll(async () => {
    mkdirSync(tmpDir, { recursive: true });
    rootDir = mkdtempSync(join(tmpDir, "public-asset-"));
    writeFiles(rootDir, {
      "package.json": JSON.stringify({ type: "module" }),
      ...publicAssetCase.files,
    });
    server = await createServer({
      root: rootDir,
      configFile: false,
      logLevel: "warn",
      plugins: [nitro({ serverDir: "./" })],
    });
    await server.listen("0" as unknown as number);
    const addr = server.httpServer?.address() as { port: number; address: string; family: string };
    const serverURL = `http://${addr.family === "IPv6" ? `[${addr.address}]` : addr.address}:${addr.port}`;
    fetchPath = (path, init) => fetch(serverURL + path, init);
  }, 30_000);

  afterAll(async () => {
    await server?.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  test("is no longer served", async () => {
    expect(await publicAssetCase.observe(fetchPath)).toEqual(publicAssetCase.existing);
    rmSync(join(rootDir, publicAssetCase.file));
    expect(await publicAssetCase.observe(fetchPath)).toEqual(publicAssetCase.removed);
  });
});

describe("vite: scan dirs outside of the vite root", () => {
  const tmpDir = fileURLToPath(new URL(".tmp", import.meta.url));

  test.each([
    { title: "a missing server dir", file: "server/api/added.ts", path: "/api/added" },
    { title: "a missing layer dir", file: "layers/a/server/routes/added.ts", path: "/added" },
    { title: "an empty server dir", dir: "server", file: "server/routes/added.ts", path: "/added" },
    { title: "a missing public dir", file: "server/public/added.txt", path: "/added.txt" },
  ])("picks up a file added to $title", async ({ dir, file, path }) => {
    mkdirSync(tmpDir, { recursive: true });
    const rootDir = mkdtempSync(join(tmpDir, "scan-outside-"));
    writeFiles(rootDir, { "app/package.json": JSON.stringify({ type: "module" }) });
    if (dir) {
      mkdirSync(join(rootDir, dir));
    }
    const server = await createServer({
      root: join(rootDir, "app"),
      configFile: false,
      logLevel: "warn",
      server: { host: "127.0.0.1", port: 0 },
      plugins: [nitro({ serverDir: "../server", scanDirs: ["../layers/a/server"] })],
    });
    try {
      await server.listen();
      const { port } = server.httpServer!.address() as { port: number };
      const fetchStatus = async () => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`);
        return [res.status, res.ok && (await res.text())];
      };
      expect(await fetchStatus()).toEqual([404, false]);

      const contents = file.endsWith(".ts") ? `export default () => "added";` : "added";
      writeFiles(rootDir, { [file]: contents });
      await expect.poll(fetchStatus, { timeout: 10_000, interval: 100 }).toEqual([200, "added"]);
    } finally {
      await server.close();
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test("keeps vite's watcher events for other plugins and rescans once", async () => {
    mkdirSync(tmpDir, { recursive: true });
    const rootDir = mkdtempSync(join(tmpDir, "scan-events-"));
    writeFiles(rootDir, { "app/package.json": JSON.stringify({ type: "module" }) });
    mkdirSync(join(rootDir, "server/api"), { recursive: true });
    const events: string[] = [];
    const server = await createServer({
      root: join(rootDir, "app"),
      configFile: false,
      logLevel: "warn",
      server: { host: "127.0.0.1", port: 0 },
      plugins: [
        {
          name: "test:watch-change",
          watchChange(id, { event }) {
            events.push(`${event}:${basename(id)}`);
          },
        },
        nitro({ serverDir: "../server" }),
      ],
    });
    try {
      await server.listen();
      const rescan = vi.spyOn(server.environments.nitro!.moduleGraph, "invalidateAll");
      const apiDir = join(rootDir, "server/api");
      await expect
        .poll(() => Object.keys(server.watcher.getWatched()).map((dir) => normalize(dir)))
        .toContain(apiDir);
      writeFiles(rootDir, { "server/api/added.ts": `export default () => "added";` });
      await expect.poll(() => events, { timeout: 10_000 }).toContain("create:added.ts");
      await expect.poll(() => rescan.mock.calls.length).toBe(1);
      rmSync(join(apiDir, "added.ts"));
      await expect.poll(() => events, { timeout: 10_000 }).toContain("delete:added.ts");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(rescan).toHaveBeenCalledTimes(2);
    } finally {
      await server.close();
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test("does not reload for files matching `server.watch.ignored`", async () => {
    mkdirSync(tmpDir, { recursive: true });
    const rootDir = mkdtempSync(join(tmpDir, "scan-ignored-"));
    writeFiles(rootDir, { "app/package.json": JSON.stringify({ type: "module" }) });
    for (const dir of ["glob", "regexp", "function"]) {
      mkdirSync(join(rootDir, "server/api", dir), { recursive: true });
    }
    const server = await createServer({
      root: join(rootDir, "app"),
      configFile: false,
      logLevel: "warn",
      server: {
        host: "127.0.0.1",
        port: 0,
        watch: {
          ignored: ["**/glob/**", /\/regexp\//, (path) => path.includes("/function/")],
        },
      },
      plugins: [nitro({ serverDir: "../server" })],
    });
    try {
      await server.listen();
      const { port } = server.httpServer!.address() as { port: number };
      const status = async (name: string) =>
        (await fetch(`http://127.0.0.1:${port}/api/${name}`)).status;
      const ignored = ["glob/added", "regexp/added", "function/added"];
      const contents = `export default () => "added";`;

      for (const name of ignored) {
        writeFiles(rootDir, { [`server/api/${name}.ts`]: contents });
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(await Promise.all(ignored.map((name) => status(name)))).toEqual([404, 404, 404]);

      writeFiles(rootDir, { "server/api/added.ts": contents });
      await expect.poll(() => status("added"), { timeout: 10_000, interval: 100 }).toBe(200);
    } finally {
      await server.close();
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
