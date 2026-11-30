import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Miniflare } from "miniflare";
import { join } from "pathe";
import { build, copyPublicAssets, createNitro, prepare, prerender } from "nitro/builder";
import type { NitroConfig } from "nitro/types";
import { afterAll, describe, expect, it } from "vitest";
import * as workersStub from "../../src/presets/cloudflare/runtime/_prerender/workers.ts";
import * as socketsStub from "../../src/presets/cloudflare/runtime/_prerender/sockets.ts";
import * as emailStub from "../../src/presets/cloudflare/runtime/_prerender/email.ts";
import * as workflowsStub from "../../src/presets/cloudflare/runtime/_prerender/workflows.ts";

const tempDirs: string[] = [];

async function createFixture(files: Record<string, string>) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "nitro-cf-prerender-")));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(dir, relPath);
    await mkdir(join(fullPath, ".."), { recursive: true });
    await writeFile(fullPath, content, "utf8");
  }
  return dir;
}

async function runBuild(rootDir: string, config: NitroConfig) {
  const outDir = join(rootDir, ".output");
  const nitro = await createNitro({
    rootDir,
    serverDir: ".",
    compatibilityDate: "2026-07-01",
    logLevel: 0,
    output: { dir: outDir },
    ...config,
  });
  try {
    await prepare(nitro);
    await copyPublicAssets(nitro);
    await prerender(nitro);
    await build(nitro);
  } finally {
    await nitro.close();
  }
  return { nitro, outDir };
}

describe("cloudflare prerender with cloudflare:* server entry exports", () => {
  afterAll(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  const baseFixtureFiles = {
    "durable/draft-room.ts": /* ts */ `
      import { DurableObject, WorkerEntrypoint, WorkflowEntrypoint, env } from "cloudflare:workers";
      import { NonRetryableError } from "cloudflare:workflows";
      import { connect } from "cloudflare:sockets";
      import { EmailMessage } from "cloudflare:email";

      export class DraftRoom extends DurableObject {
        override fetch() {
          return new Response("draft-room-ok");
        }

        async ping() {
          return { ok: true, env, connect, EmailMessage, NonRetryableError };
        }
      }

      export class GreeterService extends WorkerEntrypoint {
        greet(name: string) {
          return "hello " + name;
        }
      }

      export class OrderWorkflow extends WorkflowEntrypoint {
        async run() {
          throw new NonRetryableError("stop");
        }
      }
    `,
    "server.ts": /* ts */ `
      export { DraftRoom, GreeterService, OrderWorkflow } from "./durable/draft-room.ts";
    `,
    "routes/index.ts": /* ts */ `
      import { defineHandler } from "nitro/h3";

      export default defineHandler(
        () => new Response("<!DOCTYPE html><html><body>prerendered home</body></html>", {
          headers: { "content-type": "text/html" },
        })
      );
    `,
  };

  it("prerenders routes with cloudflare-module while preserving real Worker exports", async () => {
    const rootDir = await createFixture(baseFixtureFiles);
    const { outDir } = await runBuild(rootDir, {
      preset: "cloudflare-module",
      routeRules: { "/": { prerender: true } },
    });

    expect(await readFile(join(outDir, "public/index.html"), "utf8")).toBe(
      "<!DOCTYPE html><html><body>prerendered home</body></html>"
    );

    const workerEntry = await readFile(join(outDir, "server/index.mjs"), "utf8");
    expect(workerEntry).toContain("cloudflare:workers");
    expect(workerEntry).toMatch(/export\s*\{[^}]*DraftRoom/);
    expect(workerEntry).toMatch(/export\s*\{[^}]*GreeterService/);
    expect(workerEntry).toMatch(/export\s*\{[^}]*OrderWorkflow/);
    expect(workerEntry).not.toContain("not available during prerendering");

    const mf = new Miniflare({
      modules: true,
      modulesRoot: join(outDir, "server"),
      compatibilityDate: "2025-04-01",
      scriptPath: join(outDir, "server/index.mjs"),
      compatibilityFlags: ["nodejs_compat", "no_nodejs_compat_v2"],
      durableObjects: { DRAFT_ROOM: "DraftRoom" },
    });
    try {
      const ns = await mf.getDurableObjectNamespace("DRAFT_ROOM");
      const res = await ns.get(ns.idFromName("room-1")).fetch("http://localhost/");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("draft-room-ok");
    } finally {
      await mf.dispose();
    }
  }, 120_000);

  it("prerenders routes with cloudflare-pages while preserving real Worker exports", async () => {
    const rootDir = await createFixture(baseFixtureFiles);
    const { outDir } = await runBuild(rootDir, {
      preset: "cloudflare-pages",
      routeRules: { "/": { prerender: true } },
    });

    expect(await readFile(join(outDir, "index.html"), "utf8")).toBe(
      "<!DOCTYPE html><html><body>prerendered home</body></html>"
    );

    const workerEntry = await readFile(join(outDir, "_worker.js/index.js"), "utf8");
    expect(workerEntry).toContain("cloudflare:workers");
    expect(workerEntry).toMatch(/export\s*\{[^}]*DraftRoom/);
    expect(workerEntry).not.toContain("not available during prerendering");
  }, 120_000);

  it("prerenders routes with cloudflare-module and the vite builder", async () => {
    const rootDir = await createFixture(baseFixtureFiles);
    const outDir = join(rootDir, ".output");
    const nitro = await createNitro({
      rootDir,
      serverDir: ".",
      preset: "cloudflare-module",
      builder: "vite",
      compatibilityDate: "2026-07-01",
      logLevel: 0,
      output: { dir: outDir },
      routeRules: { "/": { prerender: true } },
    });
    try {
      await prepare(nitro);
      await build(nitro);
    } finally {
      await nitro.close();
    }

    expect(await readFile(join(outDir, "public/index.html"), "utf8")).toBe(
      "<!DOCTYPE html><html><body>prerendered home</body></html>"
    );

    const workerEntry = await readFile(join(outDir, "server/index.mjs"), "utf8");
    expect(workerEntry).toContain("cloudflare:workers");
    expect(workerEntry).toMatch(/export\s*\{[^}]*DraftRoom/);
    expect(workerEntry).not.toContain("not available during prerendering");
  }, 120_000);

  it("supports server.ts with both a default handler and cloudflare:workers exports", async () => {
    const rootDir = await createFixture({
      ...baseFixtureFiles,
      "server.ts": /* ts */ `
        export { DraftRoom } from "./durable/draft-room.ts";

        export default {
          fetch(req: Request) {
            const url = new URL(req.url);
            if (url.pathname === "/from-entry") {
              return new Response("<!DOCTYPE html><html><body>from server entry</body></html>", {
                headers: { "content-type": "text/html" },
              });
            }
            return new Response("not found", { status: 404 });
          },
        };
      `,
    });

    const { outDir } = await runBuild(rootDir, {
      preset: "cloudflare-module",
      prerender: { crawlLinks: false, routes: ["/from-entry"] },
    });

    expect(await readFile(join(outDir, "public/from-entry/index.html"), "utf8")).toBe(
      "<!DOCTYPE html><html><body>from server entry</body></html>"
    );
  }, 120_000);

  it("lets user $prerender alias override the built-in cloudflare:workers stub", async () => {
    const rootDir = await createFixture({
      "custom-stub.mjs": /* js */ `
        export class DurableObject {}
        export const env = { CUSTOM_STUB: "from-user-alias" };
      `,
      "server.ts": /* ts */ `
        import { DurableObject } from "cloudflare:workers";
        export class CustomRoom extends DurableObject {}
      `,
      "routes/index.ts": /* ts */ `
        import { env } from "cloudflare:workers";
        import { defineHandler } from "nitro/h3";

        export default defineHandler(
          () =>
            new Response("<!DOCTYPE html><html><body>" + String(env.CUSTOM_STUB) + "</body></html>", {
              headers: { "content-type": "text/html" },
            })
        );
      `,
      "nitro.config.ts": /* ts */ `
        export default {
          $prerender: {
            alias: {
              "cloudflare:workers": "./custom-stub.mjs",
            },
          },
        };
      `,
    });

    const { outDir } = await runBuild(rootDir, {
      preset: "cloudflare-module",
      prerender: { crawlLinks: false, routes: ["/"] },
    });

    expect(await readFile(join(outDir, "public/index.html"), "utf8")).toBe(
      "<!DOCTYPE html><html><body>from-user-alias</body></html>"
    );
  }, 120_000);

  it("works with the unbundled prerenderer (builder: false)", async () => {
    const rootDir = await createFixture(baseFixtureFiles);
    const outDir = join(rootDir, ".output");
    const nitro = await createNitro({
      rootDir,
      serverDir: ".",
      preset: "cloudflare-module",
      compatibilityDate: "2026-07-01",
      logLevel: 0,
      output: { dir: outDir },
      routeRules: { "/": { prerender: true } },
    });
    nitro.hooks.hook("prerender:config", (config) => {
      config.builder = false;
    });
    try {
      await prepare(nitro);
      await copyPublicAssets(nitro);
      await prerender(nitro);
    } finally {
      await nitro.close();
    }

    expect(await readFile(join(outDir, "public/index.html"), "utf8")).toBe(
      "<!DOCTYPE html><html><body>prerendered home</body></html>"
    );
  }, 120_000);

  it("throws explicit errors when stubbed cloudflare:* runtime APIs are invoked", () => {
    class SubDO extends workersStub.DurableObject {}
    expect(() => new SubDO()).toThrow(
      "`DurableObject` from `cloudflare:workers` is not available during prerendering."
    );
    expect(() => new workersStub.WorkerEntrypoint()).toThrow("WorkerEntrypoint");
    expect(() => new workersStub.WorkflowEntrypoint()).toThrow("WorkflowEntrypoint");
    expect(() => new workersStub.WorkflowStep()).toThrow("WorkflowStep");
    expect(() => new workersStub.RpcTarget()).toThrow("RpcTarget");
    expect(() => new workersStub.RpcStub()).toThrow("RpcStub");
    expect(() => workersStub.waitUntil()).toThrow("waitUntil");
    expect(() => workersStub.withEnv()).toThrow("withEnv");
    expect(() => workersStub.withExports()).toThrow("withExports");
    expect(() => workersStub.withEnvAndExports()).toThrow("withEnvAndExports");
    expect(workersStub.env).toEqual({});
    expect(workersStub.exports).toEqual({});
    expect(workersStub.cache).toEqual({});
    expect(workersStub.tracing).toEqual({});

    expect(() => socketsStub.connect()).toThrow("cloudflare:sockets");
    expect(() => new emailStub.EmailMessage()).toThrow("cloudflare:email");

    const err = new workflowsStub.NonRetryableError("boom", "CustomErr");
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("boom");
    expect(err.name).toBe("CustomErr");
  });
});
