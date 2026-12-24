import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "pathe";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

const ZEPHYR_PRESET_PATH = "../../src/presets/zephyr/preset.ts";

const importDepMock = vi.hoisted(() => vi.fn());
vi.mock("../../src/utils/dep.ts", () => ({
  importDep: importDepMock,
}));

async function getZephyrPreset() {
  const { default: presets } = await import(ZEPHYR_PRESET_PATH);
  return presets[0];
}

describe("zephyr preset", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("extends base-worker", async () => {
    const preset = await getZephyrPreset();
    expect(preset.extends).toBe("base-worker");
    expect(preset.output?.publicDir).toBe("{{ output.dir }}/client/{{ baseURL }}");
    expect(preset.commands?.deploy).toBeTypeOf("function");
  });

  it("adds cloudflare externals and node compat", async () => {
    const preset = await getZephyrPreset();
    const hooks = preset.hooks!;

    const nitro = {
      options: {
        preset: "zephyr",
        rootDir: process.cwd() + "/",
        output: {
          dir: "/tmp/zephyr-output",
          serverDir: "/tmp/zephyr-output/server",
        },
        alias: { "node:fs": "/custom/fs" },
        inject: {},
        polyfills: [],
        builtinModules: [],
        unenv: [],
      },
      logger: {
        info: vi.fn(),
        success: vi.fn(),
      },
    } as any;

    await hooks["build:before"]?.(nitro);
    expect(nitro.options.alias).toEqual({ "node:fs": "/custom/fs" });
    const { resolveBuildEnv } = await import("../../src/build/env.ts");
    const env = await resolveBuildEnv(nitro);
    expect(env.external).toContain("cloudflare:workers");
    expect(env.external).toContain("node:fs");
    expect(env.alias["node:path"]).toBe("node:path");
    expect(env.alias["node:fs"]).toBe("/custom/fs");
    expect(env.inject.Buffer).toEqual(["node:buffer", "Buffer"]);
    expect(nitro.logger.info).not.toHaveBeenCalled();
    expect(nitro.logger.success).not.toHaveBeenCalled();
  });

  it("resolves workerd entries of dependencies", async () => {
    const preset = await getZephyrPreset();
    expect(preset.exportConditions).toEqual(["workerd", "worker"]);
  });

  it("stubs `cloudflare:*` modules while prerendering", async () => {
    const preset = await getZephyrPreset();
    const prerenderer = {
      options: { alias: {}, inject: {}, polyfills: [], builtinModules: [], unenv: [] },
    } as any;

    await preset.hooks!["prerender:init"]?.(prerenderer);
    const { resolveBuildEnv } = await import("../../src/build/env.ts");
    const env = await resolveBuildEnv(prerenderer);
    expect(env.alias["cloudflare:workers"]).toMatch(/_prerender\/workers$/);
  });

  it.each([
    { layout: "default", baseURL: "/", publicDir: ".output/client", files: ["index.html"] },
    {
      layout: "default",
      baseURL: "/docs/",
      publicDir: ".output/client/docs",
      files: ["docs/index.html"],
    },
    {
      layout: "custom",
      baseURL: "/docs/",
      publicDir: ".output/assets",
      files: ["docs/index.html"],
    },
    // The parent of the public dir is the project root, which must not be uploaded
    { layout: "project", baseURL: "/dist/", publicDir: "dist", files: ["dist/index.html"] },
  ])(
    "deploys only public assets of static builds ($layout layout, base $baseURL)",
    async ({ baseURL, publicDir, files }) => {
      const rootDir = await mkdtemp(join(tmpdir(), "nitro-zephyr-"));
      onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
      await mkdir(join(rootDir, publicDir), { recursive: true });
      await writeFile(join(rootDir, publicDir, "index.html"), "hello");
      await writeFile(join(rootDir, ".env"), "SECRET=1");

      const uploaded: string[] = [];
      const uploadOutputToZephyr = vi.fn(async ({ outputDir }: { outputDir: string }) => {
        const entries = await readdir(outputDir, { recursive: true, withFileTypes: true });
        for (const entry of entries) {
          if (entry.isFile()) {
            uploaded.push(relative(outputDir, join(entry.parentPath, entry.name)));
          }
        }
        return { deploymentUrl: null };
      });
      importDepMock.mockResolvedValue({ uploadOutputToZephyr });

      const preset = await getZephyrPreset();
      const nitro = {
        options: {
          static: true,
          rootDir,
          buildDir: join(rootDir, "node_modules/.nitro"),
          baseURL,
          output: { dir: join(rootDir, ".output"), publicDir: join(rootDir, publicDir) },
        },
        logger: { info: vi.fn(), success: vi.fn() },
      } as any;

      await (preset.commands!.deploy as (nitro: any) => Promise<void>)(nitro);

      expect(uploaded).toEqual(files);
      expect(uploadOutputToZephyr).toHaveBeenCalledWith({
        rootDir,
        baseURL,
        outputDir: baseURL === "/" ? join(rootDir, publicDir) : expect.any(String),
        ssr: false,
      });
    }
  );

  it("stages each static deploy in its own temporary directory", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "nitro-zephyr-"));
    onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
    // Overlaps with a staging directory inside of the build dir
    const publicDir = join(rootDir, ".output/zephyr/docs");
    await mkdir(publicDir, { recursive: true });
    await writeFile(join(publicDir, "index.html"), "hello");

    const outputDirs: string[] = [];
    let pending = 2;
    let release: () => void;
    const allStaged = new Promise<void>((resolve) => (release = resolve));
    const uploadOutputToZephyr = vi.fn(async ({ outputDir }: { outputDir: string }) => {
      outputDirs.push(outputDir);
      if (--pending === 0) {
        release();
      }
      await allStaged;
      expect(await readdir(join(outputDir, "docs"))).toEqual(["index.html"]);
      return { deploymentUrl: null };
    });
    importDepMock.mockResolvedValue({ uploadOutputToZephyr });

    const preset = await getZephyrPreset();
    const nitro = {
      options: {
        static: true,
        rootDir,
        buildDir: join(rootDir, ".output"),
        baseURL: "/docs/",
        output: { dir: join(rootDir, ".output"), publicDir },
      },
      logger: { info: vi.fn(), success: vi.fn() },
    } as any;

    const deploy = preset.commands!.deploy as (nitro: any) => Promise<void>;
    await Promise.all([deploy(nitro), deploy(nitro)]);

    expect(new Set(outputDirs).size).toBe(2);
    expect(await readdir(publicDir)).toEqual(["index.html"]);
    for (const outputDir of outputDirs) {
      await expect(readdir(outputDir)).rejects.toThrow("ENOENT");
    }
  });

  it("does not fail a static deploy when its staging directory cannot be removed", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "nitro-zephyr-"));
    onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
    await writeFile(join(rootDir, "index.html"), "hello");

    let stagingDir: string;
    const uploadOutputToZephyr = vi.fn(async ({ outputDir }: { outputDir: string }) => {
      stagingDir = outputDir;
      return { deploymentUrl: null };
    });
    importDepMock.mockResolvedValue({ uploadOutputToZephyr });
    vi.doMock("node:fs/promises", async (importOriginal) => ({
      ...(await importOriginal<typeof import("node:fs/promises")>()),
      rm: vi.fn().mockRejectedValue(new Error("EACCES")),
    }));
    onTestFinished(async () => {
      vi.doUnmock("node:fs/promises");
      await rm(stagingDir, { recursive: true, force: true });
    });

    const preset = await getZephyrPreset();
    const nitro = {
      options: {
        static: true,
        rootDir,
        baseURL: "/docs/",
        output: { dir: rootDir, publicDir: rootDir },
      },
      logger: { info: vi.fn(), success: vi.fn(), warn: vi.fn() },
    } as any;

    await (preset.commands!.deploy as (nitro: any) => Promise<void>)(nitro);
    expect(nitro.logger.success).toHaveBeenCalled();
    expect(nitro.logger.warn).toHaveBeenCalledWith(expect.stringContaining("EACCES"));
  });

  it("deploys with the deploy command", async () => {
    const uploadOutputToZephyr = vi.fn().mockResolvedValue({
      deploymentUrl: "https://example.zephyr-cloud.io",
      entrypoint: "server/index.mjs",
    });
    importDepMock.mockResolvedValue({ uploadOutputToZephyr });

    const preset = await getZephyrPreset();

    const nitro = {
      options: {
        rootDir: "/tmp/project",
        baseURL: "/docs/",
        output: {
          dir: "/tmp/zephyr-output",
          publicDir: "client/docs",
        },
      },
      logger: {
        info: vi.fn(),
        success: vi.fn(),
      },
    } as any;

    await (preset.commands!.deploy as (nitro: any) => Promise<void>)(nitro);

    expect(importDepMock).toHaveBeenCalledWith({
      id: "zephyr-agent",
      dir: "/tmp/project",
    });
    expect(uploadOutputToZephyr).toHaveBeenCalledWith({
      rootDir: "/tmp/project",
      baseURL: "/docs/",
      outputDir: "/tmp/zephyr-output",
      publicDir: "/tmp/zephyr-output/client/docs",
    });
    expect(nitro.logger.success).toHaveBeenCalledWith(
      "[zephyr-nitro-preset] Zephyr deployment succeeded: https://example.zephyr-cloud.io"
    );
    expect(nitro.logger.info).not.toHaveBeenCalled();
  });

  it("skips deploy on build by default", async () => {
    const uploadOutputToZephyr = vi.fn().mockResolvedValue({
      deploymentUrl: "https://example.zephyr-cloud.io",
      entrypoint: "server/index.mjs",
    });
    importDepMock.mockResolvedValue({ uploadOutputToZephyr });

    const preset = await getZephyrPreset();
    const hooks = preset.hooks!;
    const nitro = {
      options: {
        output: {
          dir: "/tmp/zephyr-output",
        },
      },
      logger: {
        info: vi.fn(),
        success: vi.fn(),
      },
    } as any;

    await hooks.compiled?.(nitro);

    expect(importDepMock).not.toHaveBeenCalled();
    expect(uploadOutputToZephyr).not.toHaveBeenCalled();
    expect(nitro.logger.info).toHaveBeenCalledWith(
      "[zephyr-nitro-preset] Skipping Zephyr deploy on build (use `nitro deploy` or set `zephyr.deployOnBuild`)."
    );
    expect(nitro.logger.success).not.toHaveBeenCalled();
  });

  it("deploys on build once with deployOnBuild", async () => {
    const uploadOutputToZephyr = vi.fn().mockResolvedValue({ deploymentUrl: undefined });
    importDepMock.mockResolvedValue({ uploadOutputToZephyr });

    const preset = await getZephyrPreset();
    const hooks = preset.hooks!;
    const nitro = {
      options: {
        rootDir: "/tmp/project",
        baseURL: "/",
        zephyr: { deployOnBuild: true },
        output: {
          dir: "/tmp/zephyr-output",
          publicDir: "client",
        },
      },
      logger: {
        info: vi.fn(),
        success: vi.fn(),
      },
    } as any;

    await hooks.compiled?.(nitro);
    expect(uploadOutputToZephyr).toHaveBeenCalledTimes(1);
    expect(nitro.logger.success).toHaveBeenCalledWith(
      "[zephyr-nitro-preset] Zephyr deployment succeeded."
    );

    await (preset.commands!.deploy as (nitro: any) => Promise<void>)(nitro);
    expect(uploadOutputToZephyr).toHaveBeenCalledTimes(1);
    expect(nitro.logger.info).toHaveBeenCalledWith(
      "[zephyr-nitro-preset] Zephyr deployment already done during build."
    );
  });
});
