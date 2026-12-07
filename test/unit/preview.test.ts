import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import { parseArgs, type ArgsDef } from "citty";
import consola from "consola";
import { join } from "pathe";
import * as srvx from "srvx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import previewCommand from "../../src/cli/commands/preview.ts";
import { startPreview } from "../../src/preview.ts";

vi.mock("srvx", () => ({ serve: vi.fn() }));

const hasBun = (() => {
  try {
    execSync("bun --version", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("preview", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "nitro-preview-"));
    await writeFile(join(rootDir, "nitro.config.mjs"), "export default {};");
    vi.spyOn(consola, "box").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(rootDir, { recursive: true, force: true });
  });

  async function writeBuild(date: Date) {
    await mkdir(join(rootDir, ".output"), { recursive: true });
    await writeFile(
      join(rootDir, ".output/nitro.json"),
      JSON.stringify({ date: date.toJSON(), preset: "node-server", versions: { nitro: "3" } })
    );
  }

  it.each([undefined, "15432"])(
    "applies dotenv before constructing the CLI server with shell PORT=%s",
    async (port) => {
      vi.stubEnv("PORT", port);
      await writeFile(join(rootDir, ".env"), "PORT=14321\n");
      const serve = vi.mocked(srvx.serve).mockImplementation(() => {
        expect(process.env.PORT).toBe(port || "14321");
        return { serve: vi.fn() } as unknown as ReturnType<typeof srvx.serve>;
      });

      // No build output: startPreview throws after the server has been constructed
      await expect(
        previewCommand.run!({
          args: parseArgs(["--dir", rootDir], previewCommand.args as ArgsDef),
          rawArgs: [],
          cmd: previewCommand,
        })
      ).rejects.toThrow("Make sure to build first");

      expect(serve).toHaveBeenCalledOnce();
    }
  );

  it("warns when the config changed after the build", async () => {
    await writeBuild(new Date(Date.now() - 60_000));
    const warn = vi.spyOn(consola, "warn").mockImplementation(() => {});
    const preview = await startPreview({ rootDir });
    await preview.close();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("`nitro.config.mjs` changed after"));
  });

  it("does not warn for a build newer than the config", async () => {
    await writeBuild(new Date(Date.now() + 60_000));
    const warn = vi.spyOn(consola, "warn").mockImplementation(() => {});
    const preview = await startPreview({ rootDir });
    await preview.close();
    expect(warn).not.toHaveBeenCalled();
  });

  it.runIf(hasBun && !process.versions.bun)(
    "runs bun preset builds with bun when not running in Bun",
    async () => {
      await mkdir(join(rootDir, ".output/server"), { recursive: true });
      await writeFile(
        join(rootDir, ".output/nitro.json"),
        JSON.stringify({
          date: new Date(Date.now() + 60_000).toJSON(),
          preset: "bun",
          versions: { nitro: "3" },
          serverEntry: "server/index.mjs",
          commands: { preview: "bun run ./server/index.mjs" },
        })
      );
      await writeFile(
        join(rootDir, ".output/server/index.mjs"),
        "export default { fetch: () => new Response(globalThis.Bun ? 'bun' : 'node') };"
      );
      vi.spyOn(consola, "info").mockImplementation(() => {});
      const preview = await startPreview({ rootDir });
      try {
        const res = await preview.fetch(new Request("http://localhost/") as any);
        expect(await res.text()).toBe("bun");
      } finally {
        await preview.close();
      }
    }
  );

  it.skipIf(process.platform === "win32" || process.versions.bun)(
    "waits for the wrangler process to exit on close",
    async () => {
      const binPath = join(rootDir, "node_modules/wrangler/bin/wrangler.mjs");
      await mkdir(join(rootDir, "node_modules/.bin"), { recursive: true });
      await mkdir(join(rootDir, "node_modules/wrangler/bin"), { recursive: true });
      await writeFile(
        join(rootDir, "node_modules/wrangler/package.json"),
        JSON.stringify({ name: "wrangler", bin: { wrangler: "./bin/wrangler.mjs" } })
      );
      await writeFile(binPath, FAKE_WRANGLER_BIN);
      await chmod(binPath, 0o755);
      await symlink("../wrangler/bin/wrangler.mjs", join(rootDir, "node_modules/.bin/wrangler"));
      await mkdir(join(rootDir, ".output"), { recursive: true });
      await writeFile(
        join(rootDir, ".output/nitro.json"),
        JSON.stringify({
          date: new Date(Date.now() + 60_000).toJSON(),
          preset: "cloudflare-module",
          versions: { nitro: "3" },
          commands: { preview: "npx wrangler --cwd ./ dev" },
        })
      );
      vi.spyOn(consola, "info").mockImplementation(() => {});

      const preview = await startPreview({ rootDir });
      const pid = Number(await readFile(join(rootDir, "wrangler.pid"), "utf8"));
      try {
        await preview.close();
        expect(isAlive(pid)).toBe(false);
      } finally {
        if (isAlive(pid)) {
          process.kill(pid, "SIGKILL");
        }
      }
    },
    20_000
  );
});

const FAKE_WRANGLER_BIN = `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
writeFileSync("wrangler.pid", String(process.pid));
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
createServer((_req, res) => res.end("ok")).listen(port, "localhost");
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 200));
`;

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
