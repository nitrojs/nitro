import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scanMiddleware, scanPlugins, scanServerRoutes, scanTasks } from "../../src/scan.ts";
import type { Nitro } from "nitro/types";

let dir: string;

function write(...paths: string[]) {
  for (const path of paths) {
    const fullPath = join(dir, path);
    mkdirSync(join(fullPath, ".."), { recursive: true });
    writeFileSync(fullPath, "export default {}");
  }
}

const nitro = (options: Record<string, unknown> = {}) =>
  ({
    options: { scanDirs: [dir], ignore: [], ...options },
    logger: { error: vi.fn(), warn: vi.fn() },
  }) as unknown as Nitro;

const routes = async (n = nitro()) =>
  (await scanServerRoutes(n, "routes")).map((r) => [r.route, r.method, r.env].filter(Boolean));

describe("scan suffixes", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nitro-scan-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("parses method and env suffixes", async () => {
    write(
      "routes/a.get.ts",
      "routes/b.prod.ts",
      "routes/c/index.post.dev.ts",
      "routes/[id].get.ts"
    );
    expect(await routes()).toEqual([
      ["/:id", "get"],
      ["/a", "get"],
      ["/b", "prod"],
      ["/c", "post", "dev"],
    ]);
  });

  it("parses the `.ws` suffix", async () => {
    write("routes/chat.ws.ts", "routes/chat.get.ts", "routes/live.ws.dev.ts");
    const scanned = await scanServerRoutes(nitro(), "routes");
    expect(scanned.map((r) => [r.route, r.method, r.ws, r.env])).toEqual([
      ["/chat", "get", undefined, undefined],
      ["/chat", undefined, true, undefined],
      ["/live", undefined, true, "dev"],
    ]);
  });

  it("keeps known file extensions and custom suffixes", async () => {
    write(
      "routes/sitemap.xml.ts",
      "routes/docs/[slug].md.get.ts",
      "routes/v1.2.ts",
      "routes/page.mdx2.ts",
      "routes/hello.world.ts",
      "routes/[...].ts"
    );
    expect(await routes(nitro({ scanSuffixes: ["world"] }))).toEqual([
      ["/**"],
      ["/docs/:slug.md", "get"],
      ["/hello.world"],
      ["/page.mdx2"],
      ["/sitemap.xml"],
      ["/v1.2"],
    ]);
  });

  it("throws on unknown suffixes", async () => {
    write("routes/hello.world.ts");
    await expect(routes()).rejects.toThrow("Unknown suffix `.world` in `routes/hello.world.ts`");
  });

  it("keeps method and env words before the parsed suffixes", async () => {
    write("routes/foo.get.get.ts", "routes/bar.dev.post.ts");
    expect(await routes()).toEqual([
      ["/bar.dev", "post"],
      ["/foo.get", "get"],
    ]);
  });

  it("filters plugins and tasks by env suffix", async () => {
    write(
      "plugins/a.ts",
      "plugins/b.dev.ts",
      "plugins/c.prod.ts",
      "plugins/d.prerender.ts",
      "tasks/db/seed.dev.ts",
      "tasks/db/migrate.prod.ts"
    );
    const plugins = async (n: Nitro) => (await scanPlugins(n)).map((p) => p.slice(dir.length + 1));
    const tasks = async (n: Nitro) => (await scanTasks(n)).map((t) => t.name);
    expect(await plugins(nitro({ dev: true }))).toEqual(["plugins/a.ts", "plugins/b.dev.ts"]);
    expect(await plugins(nitro())).toEqual(["plugins/a.ts", "plugins/c.prod.ts"]);
    expect(await plugins(nitro({ preset: "nitro-prerender" }))).toEqual([
      "plugins/a.ts",
      "plugins/c.prod.ts",
      "plugins/d.prerender.ts",
    ]);
    expect(await tasks(nitro({ dev: true }))).toEqual(["db:seed"]);
    expect(await tasks(nitro())).toEqual(["db:migrate"]);
  });

  it("parses env suffixes in middleware", async () => {
    write("middleware/auth.ts", "middleware/log.dev.ts");
    expect((await scanMiddleware(nitro())).map((m) => m.env)).toEqual([undefined, "dev"]);
  });

  it("keeps names after a numeric order prefix", async () => {
    write(
      "middleware/1.logger.ts",
      "middleware/01.auth.ts",
      "middleware/10.cors.ts",
      "middleware/a/1.cors.ts",
      "routes/1.foo.ts"
    );
    expect((await scanMiddleware(nitro())).map((m) => m.handler.slice(dir.length + 1))).toEqual([
      "middleware/01.auth.ts",
      "middleware/1.logger.ts",
      "middleware/10.cors.ts",
      "middleware/a/1.cors.ts",
    ]);
    expect(await routes()).toEqual([["/1.foo"]]);
  });

  it.each(["1.cors.world", "a1.cors", "v1.cors"])(
    "reserves unknown suffixes in middleware/%s.ts",
    async (name) => {
      write(`middleware/${name}.ts`);
      await expect(scanMiddleware(nitro())).rejects.toThrow("Unknown suffix");
    }
  );

  it("reserves method words in middleware", async () => {
    write("middleware/1.get.ts");
    await expect(scanMiddleware(nitro())).rejects.toThrow("not supported in `middleware/`");
  });

  it("escapes router syntax in literal file names", async () => {
    write("routes/(group)/a(1)+b.ts", "routes/[id]/{c}.get.ts");
    expect(await routes()).toEqual([[String.raw`/a\(1\)\+b`], [String.raw`/:id/\{c\}`, "get"]]);
  });

  // Windows does not allow `:`, `*` or `?` in file names
  it.skipIf(process.platform === "win32")("escapes a literal colon and star", async () => {
    write("routes/example:action.ts", "routes/[...slug]/a*b.ts");
    expect(await routes()).toEqual([[String.raw`/:slug(.*)/a\*b`], [String.raw`/example\:action`]]);
  });

  it("logs and skips invalid files in dev", async () => {
    write("routes/ok.ts", "routes/hello.world.ts");
    const n = nitro({ dev: true });
    expect(await routes(n)).toEqual([["/ok"]]);
    expect(n.logger.error).toHaveBeenCalledOnce();
  });

  it("ignores test files and type declarations", async () => {
    write(
      "routes/ok.ts",
      "routes/ok.test.ts",
      "routes/ok.get.spec.ts",
      "routes/types.d.ts",
      "plugins/log.ts",
      "plugins/log.test.ts"
    );
    expect(await routes()).toEqual([["/ok"]]);
    expect((await scanPlugins(nitro())).map((p) => p.slice(dir.length + 1))).toEqual([
      "plugins/log.ts",
    ]);
  });
});
