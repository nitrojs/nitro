import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "pathe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NitroConfig, NitroHooks } from "nitro/types";
import {
  mergeWranglerConfig,
  setupWranglerCommands,
  writeWranglerConfig,
} from "../../src/presets/cloudflare/utils.ts";
import cloudflarePresets from "../../src/presets/cloudflare/preset.ts";
import { resolveRunnerDeps } from "../../src/dev/runner-deps.ts";

const modulePreset = cloudflarePresets.find(
  (preset) => preset._meta?.name === "cloudflare-module"
) as NitroConfig;
const moduleCommands = modulePreset.commands!;

function createNitroStub(
  overrides: { static?: boolean; compatibilityDate?: string; wrangler?: Record<string, any> } = {},
  root = mkdtempSync(join(tmpdir(), "nitro-cf-wrangler-"))
) {
  mkdirSync(root, { recursive: true });
  return {
    root,
    nitro: {
      options: {
        static: overrides.static ?? false,
        baseURL: "/",
        rootDir: root,
        workspaceDir: root,
        output: {
          dir: join(root, ".output"),
          serverDir: join(root, ".output/server"),
          publicDir: join(root, ".output/public"),
        },
        compatibilityDate: {
          cloudflare: overrides.compatibilityDate ?? "2025-10-24",
          default: overrides.compatibilityDate ?? "2025-10-24",
        },
        cloudflare: { deployConfig: true, nodeCompat: true, wrangler: overrides.wrangler },
        experimental: {},
        scheduledTasks: {},
      },
      logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        success: vi.fn(),
      },
    } as any,
  };
}

describe("writeWranglerConfig (cloudflare-module)", () => {
  let cleanup: string[] = [];
  beforeEach(() => {
    cleanup = [];
  });
  afterEach(() => {
    for (const dir of cleanup) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits main and ASSETS binding for a normal (non-static) build", async () => {
    const { root, nitro } = createNitroStub({ static: false });
    cleanup.push(root);
    await writeWranglerConfig(nitro, "module");
    const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
    expect(config.main).toBe("index.mjs");
    expect(config.assets).toEqual({ binding: "ASSETS", directory: "../public" });
    expect(config.no_bundle).toBe(true);
    expect(config.rules).toEqual([{ type: "ESModule", globs: ["**/*.mjs", "**/*.js"] }]);
  });

  // https://github.com/nitrojs/nitro/issues/5147
  it("does not merge a wrangler config from a parent directory", async () => {
    const parent = mkdtempSync(join(tmpdir(), "nitro-cf-parent-"));
    cleanup.push(parent);
    writeFileSync(
      join(parent, "wrangler.json"),
      JSON.stringify({
        name: "other-worker",
        routes: [{ pattern: "example.com/*", custom_domain: true }],
        vars: { FROM_PARENT: "1" },
      })
    );
    const root = join(parent, "apps/web");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@acme/web" }));
    const { nitro } = createNitroStub({}, root);

    await writeWranglerConfig(nitro, "module");

    const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
    expect(config.name).toBe("acme-web");
    expect(config.routes).toBeUndefined();
    expect(config.vars).toBeUndefined();
  });

  it("uses the local wrangler config over a parent directory config", async () => {
    const parent = mkdtempSync(join(tmpdir(), "nitro-cf-parent-"));
    cleanup.push(parent);
    writeFileSync(
      join(parent, "wrangler.json"),
      JSON.stringify({ name: "other-worker", vars: { FROM_PARENT: "1" } })
    );
    const root = join(parent, "apps/web");
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, "wrangler.json"),
      JSON.stringify({ name: "app-worker", vars: { FROM_APP: "1" } })
    );
    const { nitro } = createNitroStub({}, root);

    await writeWranglerConfig(nitro, "module");

    const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
    expect(config.name).toBe("app-worker");
    expect(config.vars).toEqual({ FROM_APP: "1" });
  });

  it("omits main, ASSETS binding and module bundling rules for a static build", async () => {
    // Regression test for nuxt/nuxt#34186 — `nuxt generate` (which sets
    // `nitro.options.static = true`) targeting cloudflare_module previously
    // wrote a wrangler.json pointing at a non-existent index.mjs.
    const { root, nitro } = createNitroStub({ static: true });
    cleanup.push(root);
    await writeWranglerConfig(nitro, "module");
    const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
    expect(config.main).toBeUndefined();
    expect(config.assets).toEqual({
      directory: "../public",
      not_found_handling: "single-page-application",
    });
    expect(config.no_bundle).toBeUndefined();
    expect(config.rules).toBeUndefined();
  });

  it("keeps an explicit assets.not_found_handling policy for a static build", async () => {
    const { root, nitro } = createNitroStub({ static: true });
    cleanup.push(root);
    writeFileSync(
      join(root, "wrangler.json"),
      JSON.stringify({ assets: { not_found_handling: "404-page" } })
    );
    await writeWranglerConfig(nitro, "module");
    const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
    expect(config.assets).toEqual({ directory: "../public", not_found_handling: "404-page" });
  });

  for (const handling of ["single-page-application", "404-page"] as const) {
    it.runIf(process.versions.bun === undefined)(
      `serves assets with native ${handling} handling`,
      { timeout: 30_000 },
      async () => {
        const { root, nitro } = createNitroStub({ static: true });
        cleanup.push(root);
        if (handling === "404-page") {
          writeFileSync(
            join(root, "wrangler.json"),
            JSON.stringify({ assets: { not_found_handling: handling } })
          );
        }
        await writeWranglerConfig(nitro, "module");
        mkdirSync(nitro.options.output.publicDir, { recursive: true });
        writeFileSync(join(nitro.options.output.publicDir, "index.html"), "<h1>SPA shell</h1>");
        writeFileSync(join(nitro.options.output.publicDir, "404.html"), "<h1>Not Found</h1>");
        writeFileSync(join(nitro.options.output.publicDir, "existing.txt"), "existing asset");

        const { unstable_startWorker } = await import("wrangler");
        const worker = await unstable_startWorker({
          config: join(nitro.options.output.serverDir, "wrangler.json"),
          bindings: {},
          dev: { remote: false },
        });
        try {
          await worker.ready;
          const missing = await worker.fetch("http://localhost/missing/route");
          expect(missing.status).toBe(handling === "single-page-application" ? 200 : 404);
          expect(await missing.text()).toBe(
            handling === "single-page-application" ? "<h1>SPA shell</h1>" : "<h1>Not Found</h1>"
          );
          const existing = await worker.fetch("http://localhost/existing.txt");
          expect(existing.status).toBe(200);
          expect(await existing.text()).toBe("existing asset");
        } finally {
          await worker.dispose();
        }
      }
    );
  }

  it("writes POSIX relative paths in generated wrangler configs", async () => {
    const { root, nitro } = createNitroStub({ static: false });
    cleanup.push(root);
    await writeWranglerConfig(nitro, "module");
    const deployConfig = JSON.parse(
      readFileSync(join(root, ".wrangler/deploy/config.json"), "utf8")
    );
    expect(deployConfig.configPath).toBe("../../.output/server/wrangler.json");

    nitro.options.output.dir = join(root, "dist");
    nitro.options.output.serverDir = join(root, "dist/nested/_worker.js");
    await writeWranglerConfig(nitro, "pages");
    const pagesConfig = JSON.parse(
      readFileSync(join(root, "dist/nested/_worker.js/wrangler.json"), "utf8")
    );
    expect(pagesConfig.pages_build_output_dir).toBe("../..");
    const pagesDeployConfig = JSON.parse(
      readFileSync(join(root, ".wrangler/deploy/config.json"), "utf8")
    );
    expect(pagesDeployConfig.configPath).toBe("../../dist/nested/_worker.js/wrangler.json");
  });

  it("merges bindings with the same name from config and the wrangler file", async () => {
    const { root, nitro } = createNitroStub({
      wrangler: {
        d1_databases: [{ binding: "DB", database_name: "app", database_id: "from-config" }],
        kv_namespaces: [{ binding: "KV", id: "kv-config" }],
      },
    });
    cleanup.push(root);
    writeFileSync(
      join(root, "wrangler.json"),
      JSON.stringify({
        d1_databases: [
          { binding: "DB", database_id: "from-file", migrations_dir: "migrations" },
          { binding: "OTHER", database_id: "other" },
        ],
        kv_namespaces: [{ binding: "KV", id: "kv-file" }],
        env: { staging: { d1_databases: [{ binding: "DB", database_id: "staging" }] } },
      })
    );
    await writeWranglerConfig(nitro, "module");
    const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
    expect(config.d1_databases).toEqual([
      {
        binding: "DB",
        database_name: "app",
        database_id: "from-config",
        migrations_dir: "migrations",
      },
      { binding: "OTHER", database_id: "other" },
    ]);
    expect(config.kv_namespaces).toEqual([{ binding: "KV", id: "kv-config" }]);
    expect(config.env.staging.d1_databases).toEqual([{ binding: "DB", database_id: "staging" }]);
  });

  it("reads a wrangler.jsonc with comments and trailing commas", async () => {
    const { root, nitro } = createNitroStub();
    cleanup.push(root);
    writeFileSync(
      join(root, "wrangler.jsonc"),
      `{
  // Worker name
  "name": "my-worker",
  "vars": { "A": "1", },
}`
    );
    await writeWranglerConfig(nitro, "module");
    const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
    expect(config.name).toBe("my-worker");
    expect(config.vars).toEqual({ A: "1" });
  });

  it("generates a valid worker name from a scoped package name", async () => {
    const { root, nitro } = createNitroStub();
    cleanup.push(root);
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@acme/my-app" }));
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git/config"), "[core]\n");
    writeFileSync(join(root, "wrangler.json"), "{}");
    await writeWranglerConfig(nitro, "module");
    const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
    expect(config.name).toBe("acme-my-app");
  });

  it.each([
    ["2024-09-22", []],
    ["2024-09-23", ["nodejs_compat"]],
    ["2024-09-24", ["nodejs_compat"]],
    ["2026-08-03", ["nodejs_compat"]],
    ["2026-08-04", []],
    ["2026-08-05", []],
  ])(
    "uses the required Node.js compatibility flags for compatibility date %s",
    async (compatibilityDate, expected) => {
      const { root, nitro } = createNitroStub({ compatibilityDate });
      cleanup.push(root);
      await writeWranglerConfig(nitro, "module");
      const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
      expect(config.compatibility_flags).toEqual(expected);
    }
  );
});

describe("writeWranglerConfig override warnings", () => {
  let cleanup: string[] = [];
  beforeEach(() => {
    cleanup = [];
  });
  afterEach(() => {
    for (const dir of cleanup) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { title: "routing policy", file: { html_handling: "drop-trailing-slash" }, warns: false },
    {
      title: "matching generated values",
      file: { binding: "ASSETS", directory: "./.output/public" },
      warns: false,
    },
    {
      title: "matching directory with trailing slash",
      file: { directory: ".output/public/" },
      warns: false,
    },
    {
      title: "matching directory with Windows separators",
      file: { directory: ".\\.output\\public" },
      warns: false,
    },
    {
      title: "unset asset fields from JSON",
      file: { directory: null, binding: null },
      warns: false,
    },
    {
      title: "conflicting file binding with context routing policy",
      file: { binding: "CUSTOM" },
      ctx: { html_handling: "drop-trailing-slash" },
      warns: "file",
    },
    {
      title: "context binding precedence",
      file: { binding: "CUSTOM" },
      ctx: { binding: "ASSETS" },
      warns: false,
    },
    { title: "conflicting context binding", ctx: { binding: "CUSTOM" }, warns: "context" },
    { title: "conflicting file directory", file: { directory: "./custom" }, warns: "file" },
    {
      title: "file directory relative to generated config",
      file: { directory: "../public" },
      warns: "file",
    },
    { title: "matching context directory", ctx: { directory: "../public" }, warns: false },
    {
      title: "conflicting context directory",
      ctx: { directory: "./.output/public" },
      warns: "context",
    },
    {
      title: "binding for a static build",
      static: true,
      file: { binding: "CUSTOM" },
      warns: false,
    },
    {
      title: "conflicting directory for a static build",
      static: true,
      file: { directory: "./custom" },
      warns: "file",
    },
  ] as {
    title: string;
    static?: boolean;
    file?: Record<string, any>;
    ctx?: Record<string, any>;
    warns: false | "file" | "context";
  }[])("reports assets $title correctly", async (input) => {
    const { root, nitro } = createNitroStub({
      static: input.static,
      wrangler: input.ctx && { assets: input.ctx },
    });
    cleanup.push(root);
    if (input.file) {
      writeFileSync(join(root, "wrangler.json"), JSON.stringify({ assets: input.file }));
    }
    await writeWranglerConfig(nitro, "module");
    const config = JSON.parse(readFileSync(join(root, ".output/server/wrangler.json"), "utf8"));
    expect(resolve(root, ".output/server", config.assets.directory)).toBe(
      resolve(root, ".output/public")
    );
    const message = nitro.logger.warn.mock.calls
      .map(([message]: [string]) => message)
      .find((message: string) => message.includes("Wrangler config `assets`"));
    expect(Boolean(message)).toBe(Boolean(input.warns));
    if (message) {
      expect(message.includes(" set by config or modules")).toBe(input.warns === "context");
    }
    if (input.file?.html_handling || input.ctx?.html_handling) {
      expect(config.assets.html_handling).toBe("drop-trailing-slash");
    }
  });

  it("separates the context source from the key in other override warnings", async () => {
    const { root, nitro } = createNitroStub({ wrangler: { main: "./custom.mjs" } });
    cleanup.push(root);
    await writeWranglerConfig(nitro, "module");
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      "[cloudflare] Wrangler config `main` set by config or modules is overridden and will be ignored."
    );
  });
});

describe("setupWranglerCommands", () => {
  let cleanup: string[] = [];
  beforeEach(() => {
    cleanup = [];
  });
  afterEach(() => {
    for (const dir of cleanup) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createNestedProjectWithParentConfig() {
    const parent = mkdtempSync(join(tmpdir(), "nitro-cf-parent-"));
    cleanup.push(parent);
    writeFileSync(join(parent, "wrangler.json"), JSON.stringify({ name: "parent-worker" }));
    const root = join(parent, "apps/web");
    const { nitro } = createNitroStub({}, root);
    nitro.options.commands = { ...moduleCommands };
    return { parent, root, nitro };
  }

  // https://github.com/nitrojs/nitro/issues/5147
  it("points deploy at the generated wrangler config and keeps preview on `--cwd` without a parent config", async () => {
    const { root, nitro } = createNitroStub();
    cleanup.push(root);
    nitro.options.commands = { ...moduleCommands };

    await setupWranglerCommands(nitro);

    // `./` resolves to `output.dir` in deploy commands
    expect(nitro.options.commands.deploy).toBe(
      "npx wrangler deploy --config ./server/wrangler.json"
    );
    expect(nitro.options.commands.preview).toBe(moduleCommands.preview);
  });

  // https://github.com/nitrojs/nitro/issues/5147
  it("switches preview to `--config` too when a parent directory has a wrangler config and rootDir does not", async () => {
    const { nitro } = createNestedProjectWithParentConfig();

    await setupWranglerCommands(nitro);

    expect(nitro.options.commands.deploy).toBe(
      "npx wrangler deploy --config ./server/wrangler.json"
    );
    expect(nitro.options.commands.preview).toBe(
      "npx wrangler dev --config .output/server/wrangler.json --persist-to .wrangler/state"
    );
  });

  it("keeps preview on `--cwd` when rootDir has its own wrangler config alongside a parent config", async () => {
    const { root, nitro } = createNestedProjectWithParentConfig();
    writeFileSync(join(root, "wrangler.json"), JSON.stringify({ name: "app-worker" }));

    await setupWranglerCommands(nitro);

    expect(nitro.options.commands.deploy).toBe(
      "npx wrangler deploy --config ./server/wrangler.json"
    );
    expect(nitro.options.commands.preview).toBe(moduleCommands.preview);
  });

  it("uses the configured output.serverDir path relative to output.dir", async () => {
    const { root, nitro } = createNitroStub();
    cleanup.push(root);
    nitro.options.commands = { ...moduleCommands };
    nitro.options.output.serverDir = join(root, ".output/custom-server");

    await setupWranglerCommands(nitro);

    expect(nitro.options.commands.deploy).toBe(
      "npx wrangler deploy --config ./custom-server/wrangler.json"
    );
  });

  // Commands are split on spaces
  it("keeps the `--cwd` commands when the config path has a space", async () => {
    const { root, nitro } = createNestedProjectWithParentConfig();
    nitro.options.output.serverDir = join(root, ".output/custom server");

    await setupWranglerCommands(nitro);

    expect(nitro.options.commands).toEqual(moduleCommands);
  });

  it("keeps the `--cwd` commands when `deployConfig` is disabled", async () => {
    const { nitro } = createNestedProjectWithParentConfig();
    nitro.options.cloudflare.deployConfig = false;

    await setupWranglerCommands(nitro);

    expect(nitro.options.commands).toEqual(moduleCommands);
  });

  it("keeps user provided commands", async () => {
    const { nitro } = createNestedProjectWithParentConfig();
    nitro.options.commands = { deploy: "custom deploy", preview: "custom preview" };

    await setupWranglerCommands(nitro);

    expect(nitro.options.commands).toEqual({
      deploy: "custom deploy",
      preview: "custom preview",
    });
  });

  it("is wired into the cloudflare-module build:before hook", async () => {
    const { nitro } = createNestedProjectWithParentConfig();
    nitro.options.alias = {};
    nitro.options.unenv = [];
    nitro.options.plugins = [];
    nitro.options.hooks = {};

    await (modulePreset.hooks as NitroHooks)["build:before"]!(nitro);

    expect(nitro.options.commands.deploy).toBe(
      "npx wrangler deploy --config ./server/wrangler.json"
    );
    expect(nitro.options.commands.preview).toBe(
      "npx wrangler dev --config .output/server/wrangler.json --persist-to .wrangler/state"
    );
  });
});

describe("resolveRunnerDeps (miniflare)", () => {
  let cleanup: string[] = [];
  beforeEach(() => {
    cleanup = [];
  });
  afterEach(() => {
    for (const dir of cleanup) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // https://github.com/nitrojs/nitro/issues/5147
  it("ignores a wrangler config in a parent directory and loads one in rootDir", async () => {
    const parent = mkdtempSync(join(tmpdir(), "nitro-cf-parent-"));
    cleanup.push(parent);
    writeFileSync(join(parent, "wrangler.json"), JSON.stringify({ name: "parent-worker" }));
    const root = join(parent, "apps/web");
    const { nitro } = createNitroStub({}, root);
    nitro.options.deps = { install: false };

    const withoutLocal = await resolveRunnerDeps(nitro, "miniflare");
    expect(withoutLocal.wranglerConfigPath).toBeUndefined();
    expect(withoutLocal.wrangler).toBe(false);

    const localConfig = join(root, "wrangler.json");
    writeFileSync(localConfig, JSON.stringify({ name: "app-worker" }));

    const withLocal = await resolveRunnerDeps(nitro, "miniflare");
    expect(withLocal.wranglerConfigPath).toBe(localConfig);
    expect(withLocal.wrangler).toBe(true);
  });

  it("keeps ordinary JSON arrays with the same name when merging configs", () => {
    const config = mergeWranglerConfig(
      { vars: { ITEMS: [{ name: "same", id: 1 }] } },
      { vars: { ITEMS: [{ name: "same", id: 2 }] } }
    ) as Record<string, any>;
    expect(config.vars.ITEMS).toEqual([
      { name: "same", id: 1 },
      { name: "same", id: 2 },
    ]);
  });

  it("merges name-identified binding lists at config paths only", () => {
    const config = mergeWranglerConfig(
      {
        send_email: [{ name: "MAIL", destination_address: "a@example.com" }],
        ratelimits: [{ name: "RL", namespace_id: "1", simple: { limit: 10, period: 60 } }],
        vars: { send_email: [{ name: "same", id: 1 }] },
        env: { test: { send_email: [{ name: "MAIL", destination_address: "env@example.com" }] } },
      },
      {
        send_email: [
          {
            name: "MAIL",
            destination_address: "b@example.com",
            allowed_destination_addresses: ["ok@example.com"],
          },
        ],
        ratelimits: [
          { name: "RL", namespace_id: "2" },
          { name: "OTHER", namespace_id: "3" },
        ],
        vars: { send_email: [{ name: "same", id: 2 }] },
        env: { test: { send_email: [{ name: "MAIL", destination_address: "env2@example.com" }] } },
      }
    ) as Record<string, any>;
    expect(config.send_email).toEqual([
      {
        name: "MAIL",
        destination_address: "a@example.com",
        allowed_destination_addresses: ["ok@example.com"],
      },
    ]);
    expect(config.ratelimits).toEqual([
      { name: "RL", namespace_id: "1", simple: { limit: 10, period: 60 } },
      { name: "OTHER", namespace_id: "3" },
    ]);
    expect(config.vars.send_email).toEqual([
      { name: "same", id: 1 },
      { name: "same", id: 2 },
    ]);
    expect(config.env.test.send_email).toEqual([
      { name: "MAIL", destination_address: "env@example.com" },
    ]);
  });

  it("merges binding lists by binding with first-source precedence", () => {
    const config = mergeWranglerConfig(
      { k2: [{ binding: "STREAM", stream: "from-config" }] },
      {
        k2: [
          { binding: "STREAM", stream: "from-file", remote: true },
          { binding: "OTHER", stream: "other" },
        ],
      }
    ) as Record<string, any>;
    expect(config.k2).toEqual([
      { binding: "STREAM", stream: "from-config", remote: true },
      { binding: "OTHER", stream: "other" },
    ]);
  });

  it("merges federated credential bindings by binding", () => {
    const config = mergeWranglerConfig(
      {
        federated_credentials: [
          {
            binding: "AWS",
            provider: "aws",
            role_arn: "a",
            region: "us-east-1",
          },
        ],
      },
      {
        federated_credentials: [
          {
            binding: "AWS",
            provider: "aws",
            role_arn: "b",
            region: "eu-west-1",
            audience: "orders",
          },
        ],
      }
    ) as Record<string, any>;
    expect(config.federated_credentials).toEqual([
      {
        binding: "AWS",
        provider: "aws",
        role_arn: "a",
        region: "us-east-1",
        audience: "orders",
      },
    ]);
  });

  it("keeps ordinary JSON arrays with the same binding when merging configs", () => {
    const config = mergeWranglerConfig(
      { vars: { ITEMS: [{ binding: "A", v: 1 }] } },
      { vars: { ITEMS: [{ binding: "A", v: 2 }] } }
    ) as Record<string, any>;
    expect(config.vars.ITEMS).toEqual([
      { binding: "A", v: 1 },
      { binding: "A", v: 2 },
    ]);
  });

  it("merges binding lists in nested sections and previews", () => {
    const config = mergeWranglerConfig(
      {
        unsafe: { bindings: [{ name: "LIMITER", type: "ratelimit", namespace_id: "1" }] },
        logfwdr: { bindings: [{ name: "LOG", destination: "a" }] },
        previews: {
          send_email: [{ name: "MAIL", destination_address: "a@example.com" }],
          vars: { ITEMS: [{ name: "same", id: 1 }] },
        },
        env: {
          test: {
            logfwdr: { bindings: [{ name: "LOG", destination: "env-a" }] },
            previews: {
              ratelimits: [{ name: "RL", namespace_id: "1" }],
              vars: { ITEMS: [{ name: "same", id: 1 }] },
            },
          },
        },
      },
      {
        unsafe: { bindings: [{ name: "LIMITER", type: "ratelimit", namespace_id: "2" }] },
        logfwdr: { bindings: [{ name: "LOG", destination: "b" }] },
        previews: {
          send_email: [{ name: "MAIL", destination_address: "b@example.com" }],
          vars: { ITEMS: [{ name: "same", id: 2 }] },
        },
        env: {
          test: {
            logfwdr: { bindings: [{ name: "LOG", destination: "env-b" }] },
            previews: {
              ratelimits: [{ name: "RL", namespace_id: "2" }],
              vars: { ITEMS: [{ name: "same", id: 2 }] },
            },
          },
        },
      }
    ) as Record<string, any>;
    expect(config.unsafe.bindings).toEqual([
      { name: "LIMITER", type: "ratelimit", namespace_id: "1" },
    ]);
    expect(config.logfwdr.bindings).toEqual([{ name: "LOG", destination: "a" }]);
    expect(config.previews.send_email).toEqual([
      { name: "MAIL", destination_address: "a@example.com" },
    ]);
    expect(config.previews.vars.ITEMS).toEqual([
      { name: "same", id: 1 },
      { name: "same", id: 2 },
    ]);
    expect(config.env.test.logfwdr.bindings).toEqual([{ name: "LOG", destination: "env-a" }]);
    expect(config.env.test.previews.ratelimits).toEqual([{ name: "RL", namespace_id: "1" }]);
    expect(config.env.test.previews.vars.ITEMS).toEqual([
      { name: "same", id: 1 },
      { name: "same", id: 2 },
    ]);
  });

  it("merges containers by name", () => {
    const config = mergeWranglerConfig(
      { containers: [{ name: "app", max_instances: 5 }] },
      { containers: [{ name: "app", class_name: "App", image: "./Dockerfile", max_instances: 1 }] }
    ) as Record<string, any>;
    expect(config.containers).toEqual([
      { name: "app", class_name: "App", image: "./Dockerfile", max_instances: 5 },
    ]);
  });

  it("keeps arrays in unsafe metadata when merging configs", () => {
    const config = mergeWranglerConfig(
      { unsafe: { metadata: { items: [{ name: "same", id: 1 }] } } },
      { unsafe: { metadata: { items: [{ name: "same", id: 2 }] } } }
    ) as Record<string, any>;
    expect(config.unsafe.metadata.items).toEqual([
      { name: "same", id: 1 },
      { name: "same", id: 2 },
    ]);
  });

  it("does not change the input configs when merging", () => {
    const inline = {
      send_email: [{ name: "MAIL", destination_address: "a@example.com" }],
      env: { test: { ratelimits: [{ name: "RL", namespace_id: "1" }] } },
    };
    const file = {
      send_email: [{ name: "MAIL", destination_address: "b@example.com" }],
      env: { test: { ratelimits: [{ name: "RL", namespace_id: "2" }] } },
    };
    const inlineSnapshot = structuredClone(inline);
    const fileSnapshot = structuredClone(file);
    mergeWranglerConfig(inline, file);
    expect(inline).toEqual(inlineSnapshot);
    expect(file).toEqual(fileSnapshot);
  });

  // https://github.com/nitrojs/nitro/issues/5354
  it("merges the raw wrangler configs when an environment is selected", async () => {
    const { root, nitro } = createNitroStub({
      wrangler: {
        durable_objects: { bindings: [{ name: "DO", class_name: "Inline" }] },
        env: { test: { vars: { INLINE: "1" } } },
      },
    });
    cleanup.push(root);
    const fileConfig = {
      vars: { FILE_TOP: "1" },
      durable_objects: { bindings: [{ name: "DO", class_name: "File" }] },
    };
    writeFileSync(join(root, "wrangler.json"), JSON.stringify(fileConfig));
    nitro.options.deps = { install: false };
    vi.stubEnv("CLOUDFLARE_ENV", "test");
    const deps = await resolveRunnerDeps(nitro, "miniflare").finally(() => vi.unstubAllEnvs());
    expect(deps.wranglerEnv).toBe("test");
    expect(JSON.parse(readFileSync(deps.wrangler as string, "utf8"))).toEqual({
      vars: { FILE_TOP: "1" },
      durable_objects: { bindings: [{ name: "DO", class_name: "Inline" }] },
      env: { test: { vars: { INLINE: "1" } } },
    });
  });
});
