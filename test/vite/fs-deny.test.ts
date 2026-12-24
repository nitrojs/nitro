import { mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "pathe";
import type { InlineConfig, ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const { createServer } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

const rootDir = fileURLToPath(new URL("./fs-deny-fixture", import.meta.url));

const MARKER = "nitro-fs-deny-output";

// Server output left behind by earlier builds
const outputFiles = [
  ".output/server/index.mjs",
  ".output/server/_routes/index.mjs",
  ".vercel/output/functions/__server.func/index.mjs",
  ".netlify/v1/functions/server/main.mjs",
  "dist/_worker.js/index.js",
  "custom-out/server/index.mjs",
  "node_modules/.nitro/dev/index.mjs",
  "node_modules/.nitro/prerender/index.mjs",
  "node_modules/.nitro/vite/services/ssr/index.js",
  // Another app of the workspace
  "../fs-deny-sibling/.output/server/index.mjs",
  "../fs-deny-sibling/node_modules/.nitro/dev/index.mjs",
];

describe.each([
  ["default", {}],
  ["user `server.fs.deny`", { server: { fs: { deny: ["user-denied.txt"] } } }],
] satisfies [string, InlineConfig][])("vite:dev denies Nitro build output (%s)", (name, config) => {
  let server: ViteDevServer;
  let serverURL: string;
  const originalCwd = process.cwd();
  const hasUserDeny = name !== "default";

  const fetchFile = (path: string) => fetch(`${serverURL}/@fs${join(rootDir, path)}`);

  beforeAll(async () => {
    await cleanup();
    for (const file of [...outputFiles, ".env", "user-denied.txt"]) {
      await mkdir(dirname(join(rootDir, file)), { recursive: true });
      await writeFile(join(rootDir, file), `export const marker = "${MARKER}";\n`);
    }
    process.chdir(rootDir);
    server = await createServer({
      root: rootDir,
      logLevel: "silent",
      ...config,
      build: { outDir: "dist" },
      nitro: { output: { dir: "custom-out" } },
    });
    await server.listen("0" as unknown as number);
    const addr = server.httpServer?.address() as { port: number; address: string; family: string };
    serverURL = `http://${addr.family === "IPv6" ? `[${addr.address}]` : addr.address}:${addr.port}`;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
    process.chdir(originalCwd);
    await cleanup();
  });

  test.each(outputFiles)("denies `/@fs` access to %s", async (file) => {
    const res = await fetchFile(file);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(MARKER);
  });

  test("does not serve build output from the root", async () => {
    for (const file of outputFiles.filter((f) => !/^(?:node_modules|\.\.)\//.test(f))) {
      const res = await fetch(`${serverURL}/${file}`);
      expect(await res.text(), file).not.toContain(MARKER);
    }
  });

  test("does not serve the Vite `build.outDir` as public assets", async () => {
    const res = await fetch(`${serverURL}/_worker.js/index.js`);
    expect(await res.text()).not.toContain(MARKER);
  });

  test("keeps the configured deny list", async () => {
    const res = await fetchFile(hasUserDeny ? "user-denied.txt" : ".env");
    expect(res.status).toBe(403);
  });

  test("still serves the app", async () => {
    const res = await fetch(`${serverURL}/`);
    expect(await res.text()).toBe("fs-deny-fixture");
  });

  test("still serves sources", async () => {
    const res = await fetchFile("server.ts");
    expect(res.status).toBe(200);
  });
});

function cleanup() {
  return Promise.all(
    [
      ".output",
      ".vercel",
      ".netlify",
      "dist",
      "custom-out",
      "node_modules",
      ".env",
      "user-denied.txt",
      "../fs-deny-sibling",
    ].map((path) => rm(join(rootDir, path), { recursive: true, force: true }))
  );
}
