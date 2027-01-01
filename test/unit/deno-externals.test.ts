import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { rollup } from "rollup";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("#nitro/meta", () => ({
  version: "0.0.0-test",
  pkgDir: process.cwd(),
  runtimeDir: join(process.cwd(), "src/runtime"),
  presetsDir: join(process.cwd(), "src/presets"),
  runtimeDependencies: [],
}));

const { denoExternals } = await import("../../src/utils/deno-externals.ts");
import { createNitro } from "../../src/builder.ts";
import { getRollupConfig } from "../../src/build/rollup/config.ts";

describe("deno externals", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), "nitro-deno-externals-")));
    await writeFile(join(rootDir, "package.json"), JSON.stringify({ type: "module" }));
    await addPackage("unjwt", "0.7.2");
    await addPackage("@fixture/jwt", "2.3.4");
    await addPackage("@std/encoding", "1.0.2");
    await addPackage("outside-range", "3.0.0");
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("replaces an npm range with the installed version", async () => {
    const code = await build(`import "npm:unjwt@^0.7.0";`);

    expect(code).toContain("npm:unjwt@0.7.2");
    expect(code).not.toContain("npm:unjwt@^0.7.0");
  });

  it("resolves jsr and scoped packages without losing subpaths", async () => {
    const code = await build(`
      import "npm:@fixture/jwt@~2.3.0/edge";
      import "jsr:@std/encoding@^1.0.0/hex";
    `);

    expect(code).toContain("npm:@fixture/jwt@2.3.4/edge");
    expect(code).toContain("jsr:@std/encoding@1.0.2/hex");
  });

  it("leaves packages without a matching installed version unchanged", async () => {
    const code = await build(`
      import "npm:not-installed@^1.0.0";
      import "npm:outside-range@^2.0.0";
    `);

    expect(code).toContain("npm:not-installed@^1.0.0");
    expect(code).toContain("npm:outside-range@^2.0.0");
  });

  it("emits selected bare packages as installed npm externals", async () => {
    const code = await build(`import "unjwt";`, { packages: ["unjwt"] });

    expect(code).toContain("npm:unjwt@0.7.2");
  });

  it("pins direct externals without a range when resolution is enabled", async () => {
    const code = await build(`import "npm:unjwt";`);

    expect(code).toContain("npm:unjwt@0.7.2");
  });

  it("leaves unrelated and explicitly pinned externals unchanged", async () => {
    const code = await build(`
      import "https://example.com/mod.ts";
      import "node:fs";
      import "unrelated-package";
      import "npm:unjwt@0.7.1";
    `);

    expect(code).toContain("https://example.com/mod.ts");
    expect(code).toContain("node:fs");
    expect(code).toContain("unrelated-package");
    expect(code).toContain("npm:unjwt@0.7.1");
    expect(code).not.toContain("npm:unjwt@0.7.2");
  });

  it("preserves ranges unless installed-version resolution is enabled", async () => {
    const code = await build(`import "npm:unjwt@^0.7.0";`, {
      resolveInstalledVersions: false,
    });

    expect(code).toContain("npm:unjwt@^0.7.0");
  });

  it("externalizes configured bare subpaths without pinning when disabled", async () => {
    const code = await build(`import "unjwt/edge";`, {
      packages: ["unjwt"],
      resolveInstalledVersions: false,
    });

    expect(code).toContain("npm:unjwt/edge");
    expect(code).not.toContain("npm:unjwt@0.7.2");
  });

  it("preserves non-semver ranges unchanged", async () => {
    const code = await build(`
      import "npm:unjwt@latest";
      import "jsr:@std/encoding@latest/hex";
    `);

    expect(code).toContain("npm:unjwt@latest");
    expect(code).toContain("jsr:@std/encoding@latest/hex");
  });

  it("registers independently of Node.js tracing and only when configured", async () => {
    const enabled = await createNitro({
      rootDir,
      entry: join(rootDir, "entry.mjs"),
      compatibilityDate: "latest",
      logLevel: 0,
      builder: "rollup",
      preset: "deno_deploy",
      node: false,
      denoExternals: { resolveInstalledVersions: true },
    });
    const disabled = await createNitro({
      rootDir,
      entry: join(rootDir, "entry.mjs"),
      compatibilityDate: "latest",
      logLevel: 0,
      builder: "rollup",
      preset: "deno_deploy",
      node: false,
    });

    try {
      await Promise.all([
        enabled.hooks.callHook("build:before", enabled),
        disabled.hooks.callHook("build:before", disabled),
      ]);
      const [enabledConfig, disabledConfig] = await Promise.all([
        getRollupConfig(enabled),
        getRollupConfig(disabled),
      ]);
      expect(pluginNames(enabledConfig.plugins)).toContain("nitro:deno-externals");
      expect(pluginNames(disabledConfig.plugins)).not.toContain("nitro:deno-externals");
    } finally {
      await Promise.all([enabled.close(), disabled.close()]);
    }
  });

  async function addPackage(name: string, version: string) {
    const packageDir = join(rootDir, "node_modules", name);
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({
        name,
        version,
        type: "module",
        exports: { ".": "./index.mjs", "./edge": "./index.mjs", "./hex": "./index.mjs" },
      })
    );
    await writeFile(join(packageDir, "index.mjs"), "export {};\n");
  }

  async function build(
    entry: string,
    options: { packages?: string[]; resolveInstalledVersions?: boolean } = {}
  ) {
    const input = join(rootDir, "entry.mjs");
    await writeFile(input, entry);
    const bundle = await rollup({
      input,
      external: (id) =>
        id.startsWith("https://") || id.startsWith("node:") || id === "unrelated-package",
      plugins: [
        denoExternals({
          rootDir,
          conditions: ["deno"],
          resolveInstalledVersions: true,
          ...options,
        }),
      ],
    });
    try {
      const { output } = await bundle.generate({ format: "esm" });
      return output[0].code;
    } finally {
      await bundle.close();
    }
  }
});

function pluginNames(plugins: unknown): string[] {
  return (Array.isArray(plugins) ? plugins : []).flatMap((plugin) =>
    plugin && typeof plugin === "object" && "name" in plugin ? [String(plugin.name)] : []
  );
}
