import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { consola } from "consola";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Nitro } from "nitro/types";
import { resolveRunnerDeps } from "../../src/dev/runner-deps.ts";

const tempDirs: string[] = [];
let consolaWarn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0));
  consolaWarn = vi.spyOn(consola, "warn").mockImplementation(() => {});
});

afterEach(() => {
  consolaWarn.mockRestore();
  vi.useRealTimers();
  delete process.env.CLOUDFLARE_ENV;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface ProjectOptions {
  miniflareVersion?: string;
  wrangler?: Record<string, unknown> | string;
  wranglerFile?: "wrangler.json" | "wrangler.jsonc" | "wrangler.toml";
}

function createProject(options: ProjectOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "nitro-runner-deps-"));
  tempDirs.push(root);
  const miniflareDir = join(root, "node_modules/miniflare");
  mkdirSync(miniflareDir, { recursive: true });
  writeFileSync(
    join(miniflareDir, "package.json"),
    JSON.stringify({
      name: "miniflare",
      version: options.miniflareVersion ?? "5.20261216.0",
      type: "module",
      main: "index.js",
      exports: "./index.js",
    })
  );
  writeFileSync(join(miniflareDir, "index.js"), "export const Miniflare = class {};\n");
  if (options.wrangler) {
    const filename = options.wranglerFile ?? "wrangler.json";
    const content =
      typeof options.wrangler === "string"
        ? options.wrangler
        : JSON.stringify(options.wrangler, null, 2);
    writeFileSync(join(root, filename), content);
  }
  return root;
}

interface NitroOptions {
  rootDir: string;
  compatibilityDate?: { cloudflare?: string; default?: string };
  wrangler?: Record<string, unknown>;
  wranglerEnv?: string;
}

function createNitro(options: NitroOptions) {
  const warn = vi.fn();
  return {
    warn,
    nitro: {
      options: {
        rootDir: options.rootDir,
        deps: undefined,
        compatibilityDate: {
          cloudflare: options.compatibilityDate?.cloudflare,
          default: options.compatibilityDate?.default ?? "2026-07-01",
        },
        cloudflare:
          options.wrangler || options.wranglerEnv
            ? {
                ...(options.wrangler ? { wrangler: options.wrangler } : {}),
                ...(options.wranglerEnv ? { wranglerEnv: options.wranglerEnv } : {}),
              }
            : undefined,
      },
      logger: {
        warn,
        info: vi.fn(),
        error: vi.fn(),
        success: vi.fn(),
      },
    } as unknown as Nitro,
  };
}

async function resolve(options: NitroOptions) {
  const { nitro, warn } = createNitro(options);
  const deps = (await resolveRunnerDeps(nitro, "miniflare")) as any;
  return { deps, warn };
}

describe("resolveRunnerDeps (miniflare compatibility)", () => {
  it("uses the Nitro compatibility date when no wrangler config sets one", async () => {
    const root = createProject();
    const { deps, warn } = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-11-01" },
    });
    expect(deps.compatibilityDate).toBe("2026-11-01");
    expect(deps.miniflareOptions.defaultPersistRoot).toBe(join(root, ".wrangler/state/v3"));
    expect(deps.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("prefers the cloudflare-specific compatibility date over the default", async () => {
    const root = createProject();
    const { deps, warn } = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-06-01", cloudflare: "2026-10-01" },
    });
    expect(deps.compatibilityDate).toBe("2026-10-01");
    expect(deps.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("prefers the nearest wrangler config over the Nitro compatibility date", async () => {
    const root = createProject({
      wrangler: { compatibility_date: "2026-08-01", env: { test: {} } },
    });
    const { deps } = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-07-01" },
    });
    expect(deps.compatibilityDate).toBe("2026-08-01");
  });

  it("prefers inline wrangler compatibility_date over the config file", async () => {
    const root = createProject({
      wrangler: { compatibility_date: "2026-08-01", env: { test: {} } },
    });
    const { deps } = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-07-01" },
      wrangler: { compatibility_date: "2026-09-01" },
    });
    expect(deps.compatibilityDate).toBe("2026-09-01");
  });

  it("uses the selected wrangler environment date and inherits the top-level date", async () => {
    const root = createProject({
      wrangler: {
        compatibility_date: "2026-07-01",
        env: {
          test: { compatibility_date: "2026-08-01" },
          preview: { vars: { A: "1" } },
        },
      },
    });

    const testEnv = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-06-01" },
      wranglerEnv: "test",
    });
    expect(testEnv.deps.compatibilityDate).toBe("2026-08-01");

    const previewEnv = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-06-01" },
      wranglerEnv: "preview",
    });
    expect(previewEnv.deps.compatibilityDate).toBe("2026-07-01");
  });

  it("respects wranglerEnv and CLOUDFLARE_ENV for inline wrangler config", async () => {
    const root = createProject();
    const inline = {
      compatibility_date: "2026-09-01",
      env: { test: { compatibility_date: "2026-10-01" } },
    };

    const viaOption = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-07-01" },
      wrangler: inline,
      wranglerEnv: "test",
    });
    expect(viaOption.deps.compatibilityDate).toBe("2026-10-01");

    process.env.CLOUDFLARE_ENV = "test";
    const viaEnv = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-07-01" },
      wrangler: inline,
    });
    expect(viaEnv.deps.compatibilityDate).toBe("2026-10-01");
  });

  it("uses CLOUDFLARE_ENV to select the wrangler file environment", async () => {
    const root = createProject({
      wrangler: {
        compatibility_date: "2026-07-01",
        env: { preview: { compatibility_date: "2026-08-01" } },
      },
    });
    process.env.CLOUDFLARE_ENV = "preview";
    const { deps } = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-06-01" },
    });
    expect(deps.compatibilityDate).toBe("2026-08-01");
  });

  it("keeps `latest` when the Nitro date is today or newer and no wrangler date is set", async () => {
    const root = createProject();
    for (const nitroDate of ["2026-12-20", "2026-12-21", "latest"]) {
      const { deps, warn } = await resolve({
        rootDir: root,
        compatibilityDate: { default: nitroDate },
      });
      expect(deps.compatibilityDate, nitroDate).toBe("latest");
      expect(warn).not.toHaveBeenCalled();
    }

    const concreteRoot = createProject({
      wrangler: { compatibility_date: "2026-12-20", env: { test: {} } },
    });
    const { deps } = await resolve({
      rootDir: concreteRoot,
      compatibilityDate: { default: "latest" },
    });
    expect(deps.compatibilityDate).toBe("2026-12-20");
  });

  it("clamps dates older than 2025-11-17 to 2025-11-17 with a warning", async () => {
    const root = createProject({ miniflareVersion: "4.20260730.0" });
    const nitroCase = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2024-04-03" },
    });
    expect(nitroCase.deps.compatibilityDate).toBe("2025-11-17");
    expect(nitroCase.warn).toHaveBeenCalledTimes(1);
    expect(String(nitroCase.warn.mock.calls[0]![0])).toContain("2024-04-03");
    expect(String(nitroCase.warn.mock.calls[0]![0])).toContain("2025-11-17");

    const wranglerRoot = createProject({
      miniflareVersion: "4.20260730.0",
      wrangler: { compatibility_date: "2025-04-01", env: { test: {} } },
    });
    const wranglerCase = await resolve({
      rootDir: wranglerRoot,
      compatibilityDate: { default: "latest" },
    });
    expect(wranglerCase.deps.compatibilityDate).toBe("2025-11-17");
    expect(wranglerCase.warn).toHaveBeenCalledTimes(1);
    expect(String(wranglerCase.warn.mock.calls[0]![0])).toContain("2025-04-01");

    const boundaryRoot = createProject({ miniflareVersion: "4.20260730.0" });
    const boundary = await resolve({
      rootDir: boundaryRoot,
      compatibilityDate: { default: "2025-11-17" },
    });
    expect(boundary.deps.compatibilityDate).toBe("2025-11-17");
    expect(boundary.warn).not.toHaveBeenCalled();
  });

  it("does not warn that miniflare 5 requires `^4`", async () => {
    const root = createProject({ miniflareVersion: "5.20261216.0" });
    await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-11-01" },
    });
    expect(consolaWarn).not.toHaveBeenCalledWith(expect.stringContaining("requires `^4`"));
  });

  it("injects temporary legacy_module_registry when the effective date enables the new registry", async () => {
    const latestRoot = createProject({ miniflareVersion: "5.20261216.0" });
    const latest = await resolve({
      rootDir: latestRoot,
      compatibilityDate: { default: "latest" },
    });
    expect(latest.deps.compatibilityDate).toBe("latest");
    expect(latest.deps.miniflareOptions.compatibilityFlags).toEqual(["legacy_module_registry"]);
    expect(latest.warn).not.toHaveBeenCalled();

    for (const date of ["2026-11-17", "2026-12-20", "2027-01-01"]) {
      const { deps } = await resolve({
        rootDir: latestRoot,
        compatibilityDate: { default: date },
      });
      expect(deps.miniflareOptions.compatibilityFlags, date).toEqual(["legacy_module_registry"]);
    }

    const alphaRoot = createProject({ miniflareVersion: "5.20261208.1-alpha" });
    const alpha = await resolve({
      rootDir: alphaRoot,
      compatibilityDate: { default: "latest" },
    });
    expect(alpha.deps.miniflareOptions.compatibilityFlags).toEqual(["legacy_module_registry"]);
  });

  it("does not inject legacy_module_registry before the threshold, on miniflare 4 or with an unparseable version", async () => {
    const root = createProject({ miniflareVersion: "5.20261216.0" });
    for (const date of ["2025-11-17", "2026-11-01", "2026-11-16"]) {
      const { deps, warn } = await resolve({
        rootDir: root,
        compatibilityDate: { default: date },
      });
      expect(deps.miniflareOptions.compatibilityFlags, date).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    }

    const miniflare4Root = createProject({ miniflareVersion: "4.20260730.0" });
    const miniflare4 = await resolve({
      rootDir: miniflare4Root,
      compatibilityDate: { default: "latest" },
    });
    expect(miniflare4.deps.miniflareOptions.compatibilityFlags).toBeUndefined();

    const unparseableRoot = createProject({ miniflareVersion: "5.0.0" });
    const unparseable = await resolve({
      rootDir: unparseableRoot,
      compatibilityDate: { default: "latest" },
    });
    expect(unparseable.deps.miniflareOptions.compatibilityFlags).toBeUndefined();
  });

  it("does not duplicate legacy_module_registry when the user already configured it", async () => {
    const root = createProject({
      miniflareVersion: "5.20261216.0",
      wrangler: {
        compatibility_date: "2026-12-20",
        compatibility_flags: ["legacy_module_registry"],
        env: { test: {} },
      },
    });
    const fileCase = await resolve({
      rootDir: root,
      compatibilityDate: { default: "latest" },
    });
    expect(fileCase.deps.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(fileCase.warn).not.toHaveBeenCalled();

    const inlineRoot = createProject({ miniflareVersion: "5.20261216.0" });
    const inlineCase = await resolve({
      rootDir: inlineRoot,
      compatibilityDate: { default: "latest" },
      wrangler: { compatibility_flags: ["legacy_module_registry"] },
    });
    expect(inlineCase.deps.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(inlineCase.warn).not.toHaveBeenCalled();
  });

  it("never injects legacy_module_registry when new_module_registry is configured and warns once", async () => {
    const root = createProject({
      miniflareVersion: "5.20261216.0",
      wrangler: {
        compatibility_date: "2026-12-20",
        compatibility_flags: ["new_module_registry"],
        env: { test: { compatibility_flags: ["legacy_module_registry"] } },
      },
    });
    const inlineCase = await resolve({
      rootDir: root,
      compatibilityDate: { default: "latest" },
      wrangler: { compatibility_flags: ["new_module_registry"] },
    });
    expect(inlineCase.deps.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(inlineCase.warn).toHaveBeenCalledTimes(1);
    expect(String(inlineCase.warn.mock.calls[0]![0])).toContain("new_module_registry");
    expect(String(inlineCase.warn.mock.calls[0]![0])).toContain("legacy_module_registry");

    // User flags from the file and inline config are combined.
    const mergedRoot = createProject({
      miniflareVersion: "5.20261216.0",
      wrangler: {
        compatibility_date: "2026-12-20",
        compatibility_flags: ["legacy_module_registry"],
        env: { test: {} },
      },
    });
    const merged = await resolve({
      rootDir: mergedRoot,
      compatibilityDate: { default: "latest" },
      wrangler: { compatibility_flags: ["new_module_registry"] },
    });
    expect(merged.deps.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(merged.warn).toHaveBeenCalledTimes(1);

    // Selected env flags override top-level flags.
    const envRoot = createProject({
      miniflareVersion: "5.20261216.0",
      wrangler: {
        compatibility_date: "2026-12-20",
        compatibility_flags: ["new_module_registry"],
        env: {
          test: { compatibility_flags: ["legacy_module_registry"] },
          preview: { vars: { A: "1" } },
        },
      },
    });
    const envOverride = await resolve({
      rootDir: envRoot,
      compatibilityDate: { default: "latest" },
      wranglerEnv: "test",
    });
    expect(envOverride.deps.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(envOverride.warn).not.toHaveBeenCalled();

    const envNew = await resolve({
      rootDir: envRoot,
      compatibilityDate: { default: "latest" },
      wranglerEnv: "preview",
    });
    expect(envNew.deps.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(envNew.warn).toHaveBeenCalledTimes(1);
  });

  it("warns and does not inject legacy_module_registry when new_module_registry is configured before the new registry date", async () => {
    const root = createProject({ miniflareVersion: "5.20261216.0" });
    const { deps, warn } = await resolve({
      rootDir: root,
      compatibilityDate: { default: "2026-07-01" },
      wrangler: { compatibility_flags: ["new_module_registry"] },
    });
    expect(deps.compatibilityDate).toBe("2026-07-01");
    expect(deps.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain("new_module_registry");
    expect(String(warn.mock.calls[0]![0])).toContain("legacy_module_registry");
  });

  it("warns only once when resolving the same Nitro instance repeatedly", async () => {
    const root = createProject({ miniflareVersion: "5.20261216.0" });
    const { nitro, warn } = createNitro({
      rootDir: root,
      compatibilityDate: { default: "2026-07-01" },
      wrangler: { compatibility_flags: ["new_module_registry"] },
    });
    const first = (await resolveRunnerDeps(nitro, "miniflare")) as any;
    const second = (await resolveRunnerDeps(nitro, "miniflare")) as any;
    expect(first.compatibilityDate).toBe("2026-07-01");
    expect(second.compatibilityDate).toBe("2026-07-01");
    expect(first.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(second.miniflareOptions.compatibilityFlags).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
