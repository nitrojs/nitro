import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHooks } from "hookable";
import type { Nitro, NitroHooks } from "nitro/types";
import { join } from "pathe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishProductionBuild, logBuildHints } from "../../src/build/_prod.ts";

describe("finishProductionBuild", () => {
  let rootDir: string;
  let success: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), "nitro-build-prod-")));
    success = vi.fn();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(rootDir, { recursive: true, force: true });
  });

  function createNitro(overrides: Partial<Nitro["options"]> = {}) {
    const hooks = createHooks<NitroHooks>();
    return {
      hooks,
      logger: { info: vi.fn(), warn: vi.fn(), success },
      options: {
        rootDir,
        preset: "node-server",
        entry: join(rootDir, "server.ts"),
        static: false,
        logLevel: 3,
        logging: {
          buildSuccess: true,
          compressedSizes: false,
        },
        framework: {},
        commands: {},
        output: {
          dir: join(rootDir, ".output"),
          serverDir: join(rootDir, ".output/server"),
          publicDir: join(rootDir, ".output/public"),
        },
        ...overrides,
      },
    } as unknown as Nitro;
  }

  it("writes build info, logs build duration, calls compiled hook, and prints preview hint", async () => {
    const nitro = createNitro();
    let buildInfoExistedInCompiled = false;
    nitro.hooks.hook("compiled", (n) => {
      expect(n).toBe(nitro);
      buildInfoExistedInCompiled = existsSync(join(rootDir, ".output/nitro.json"));
    });

    await finishProductionBuild(nitro, {
      startTime: Date.now() - 25,
      output: { serverEntry: "index.mjs" },
    });

    const saved = JSON.parse(await readFile(join(rootDir, ".output/nitro.json"), "utf8"));
    expect(saved.serverEntry).toBe("server/index.mjs");
    expect(buildInfoExistedInCompiled).toBe(true);
    expect(success).toHaveBeenCalledWith(expect.stringMatching(/^Server built in \d+ms$/));
    expect(success).toHaveBeenCalledWith("You can preview this build using `npx nitro preview`");
  });

  it("skips build duration logging for static builds", async () => {
    const nitro = createNitro({ static: true });
    let compiledCalled = false;
    nitro.hooks.hook("compiled", () => {
      compiledCalled = true;
    });

    await finishProductionBuild(nitro, { startTime: Date.now() - 10 });

    expect(existsSync(join(rootDir, ".output/nitro.json"))).toBe(true);
    expect(compiledCalled).toBe(true);
    expect(success).not.toHaveBeenCalledWith(expect.stringMatching(/^Server built in /));
    expect(success).toHaveBeenCalledWith("You can preview this build using `npx nitro preview`");
  });

  it("skips build duration logging when logging.buildSuccess is false", async () => {
    const nitro = createNitro({
      logging: { buildSuccess: false, compressedSizes: false },
    });

    await finishProductionBuild(nitro, {
      startTime: Date.now() - 10,
      output: { serverEntry: "index.mjs" },
    });

    expect(success).not.toHaveBeenCalledWith(expect.stringMatching(/^Server built in /));
  });

  describe("logBuildHints", () => {
    it("uses defaultPreviewCommand when framework.previewCommand is unset", () => {
      const nitro = createNitro();

      logBuildHints(nitro, { defaultPreviewCommand: "npx vite preview" });

      expect(success).toHaveBeenCalledTimes(1);
      expect(success).toHaveBeenCalledWith("You can preview this build using `npx vite preview`");
    });

    it("prefers framework.previewCommand over defaultPreviewCommand", () => {
      const nitro = createNitro({
        framework: { previewCommand: "npx nuxt preview" },
      });

      logBuildHints(nitro, { defaultPreviewCommand: "npx vite preview" });

      expect(success).toHaveBeenCalledWith("You can preview this build using `npx nuxt preview`");
    });

    it("prints default deploy hint when commands.deploy is configured", () => {
      const nitro = createNitro({
        commands: { deploy: "npx wrangler deploy" },
      });

      logBuildHints(nitro);

      expect(success).toHaveBeenCalledWith(
        "You can deploy this build using `npx nitro deploy --prebuilt`"
      );
    });

    it("prints custom framework.deployCommand verbatim when commands.deploy is configured", () => {
      const nitro = createNitro({
        commands: { deploy: () => {} },
        framework: { deployCommand: "node ./scripts/deploy.mjs" },
      });

      logBuildHints(nitro);

      expect(success).toHaveBeenCalledWith(
        "You can deploy this build using `node ./scripts/deploy.mjs`"
      );
    });
  });
});
