import { fileURLToPath } from "node:url";
import type {
  ConfigEnv,
  ConfigPluginContext,
  InlineConfig,
  PluginOption,
  ResolvedConfig,
  UserConfig,
  Plugin as VitePlugin,
} from "vite";
import type { Nitro, NitroModule } from "nitro/types";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createNitro } from "../../src/nitro.ts";
import { nitro } from "../../src/vite.ts";
import type { ViteDevToolsIntegration } from "../../src/vite.ts";

const vitePkg = process.env.NITRO_VITE_PKG || "vite";
const { resolveConfig } = (await import(vitePkg)) as typeof import("vite");
const vitePath = process.env.NITRO_VITE_PKG ? import.meta.resolve(vitePkg) : undefined;
const rootDir = fileURLToPath(new URL("./plugin-options-fixture", import.meta.url));

type DevToolsContext = { docks: { register: (dock: unknown) => void } };
type Integration = ViteDevToolsIntegration<DevToolsContext>;
type IntegrationBridge = VitePlugin & {
  devtools: { setup: (context: DevToolsContext) => Promise<void> };
};

const instances = new Set<Nitro>();
afterEach(async () => {
  await Promise.all([...instances].map((instance) => instance.close()));
  instances.clear();
});

function devToolsPlugin(apply?: VitePlugin["apply"]): VitePlugin {
  return apply ? { name: "vite:devtools", apply } : { name: "vite:devtools" };
}

function findBridge(config: ResolvedConfig): IntegrationBridge | undefined {
  return config.plugins.find((plugin) => plugin.name === "nitro:devtools") as
    | IntegrationBridge
    | undefined;
}

function requireBridge(config: ResolvedConfig): IntegrationBridge {
  const bridge = findBridge(config);
  if (!bridge) {
    throw new Error("Missing Nitro DevTools bridge");
  }
  return bridge;
}

async function resolveWith(options: {
  integrations?: Integration[];
  before?: PluginOption[];
  after?: PluginOption[];
  config?: InlineConfig;
  command?: "build" | "serve";
  isPreview?: boolean;
  collect?: () => void;
}) {
  const integrations = options.integrations || [];
  const collect = options.collect || vi.fn();
  const module: NitroModule = {
    setup(instance) {
      instances.add(instance);
      instance.hooks.hook("vite:devtools", (collected) => {
        collect();
        collected.push(...integrations);
      });
    },
  };
  const inlineConfig = {
    root: rootDir,
    configFile: false,
    logLevel: "silent",
    ...options.config,
    plugins: [
      ...(options.before ?? [devToolsPlugin()]),
      nitro({
        rootDir,
        modules: [module],
        ...(vitePath ? { vite: { path: vitePath } } : {}),
      }),
      ...(options.after || []),
    ],
  } as InlineConfig;
  const command = options.command || "serve";
  const config = await resolveConfig(
    inlineConfig,
    command,
    command === "serve" ? "development" : "production",
    undefined,
    options.isPreview
  );
  return { bridge: findBridge(config), collect, config, inlineConfig };
}

async function invokeConfig(
  plugin: IntegrationBridge,
  config: UserConfig,
  env: ConfigEnv = { command: "serve", mode: "development" } as ConfigEnv
) {
  const hook = plugin.config;
  const handler = typeof hook === "object" ? hook.handler : hook;
  if (!handler) {
    return;
  }
  const context = {
    meta: { rolldownVersion: "1", rollupVersion: "5", viteVersion: "8" },
  } as unknown as ConfigPluginContext;
  return handler.call(context, config, env);
}

describe("vite: DevTools integrations", () => {
  test("forwards one context in order and merges config without mutating inputs", async () => {
    const order: string[] = [];
    const firstSetup = vi.fn((context: DevToolsContext) => {
      order.push("first");
      context.docks.register("first");
    });
    const secondSetup = vi.fn((context: DevToolsContext) => {
      order.push("second");
      context.docks.register("second");
    });
    const integrations: Integration[] = [
      {
        name: "first",
        config: {
          define: { FIRST: "true", SHARED: "'first'" },
          resolve: { alias: { first: "/first", shared: "/first" } },
        },
        devtools: { setup: firstSetup },
      },
      {
        name: "second",
        config: {
          define: { SECOND: "true", SHARED: "'second'" },
          resolve: { alias: { second: "/second", shared: "/second" } },
          plugins: [{ name: "integration-plugin-must-not-escape" }],
          devtools: true,
        } as Integration["config"],
        devtools: { setup: secondSetup },
      },
    ];
    const originalConfigs = integrations.map((integration) => structuredClone(integration.config));
    const before = { name: "user:before" };
    const after = { name: "user:after" };
    const { bridge, config, inlineConfig } = await resolveWith({
      integrations,
      before: [before, devToolsPlugin()],
      after: [after],
      config: { define: { SHARED: "'user'", USER: "true" } },
    });

    expect(config.define).toMatchObject({
      FIRST: "true",
      SECOND: "true",
      USER: "true",
      SHARED: "'second'",
    });
    expect(config.resolve.alias).toContainEqual({ find: "shared", replacement: "/second" });
    expect(config.plugins.filter((plugin) => plugin.name.startsWith("user:"))).toEqual([
      before,
      after,
    ]);
    expect(
      config.plugins.some((plugin) => plugin.name === "integration-plugin-must-not-escape")
    ).toBe(false);
    expect(config.devtools).not.toBe(true);
    expect(inlineConfig.plugins?.[0]).toBe(before);
    expect(inlineConfig.define).toEqual({ SHARED: "'user'", USER: "true" });
    expect(integrations.map((integration) => integration.config)).toEqual(originalConfigs);

    const context = Object.freeze({ docks: { register: vi.fn() } });
    await bridge!.devtools.setup(context);
    expect(order).toEqual(["first", "second"]);
    expect(firstSetup).toHaveBeenCalledWith(context);
    expect(secondSetup).toHaveBeenCalledWith(context);
    expect(context.docks.register.mock.calls).toEqual([["first"], ["second"]]);
  });

  test("supports nested and promised DevTools root plugins", async () => {
    const setup = vi.fn();
    const { bridge } = await resolveWith({
      integrations: [{ name: "nested", devtools: { setup } }],
      before: [[Promise.resolve(devToolsPlugin("serve"))]],
    });
    expect(bridge).toBeDefined();
    const context = { docks: { register: vi.fn() } };
    await bridge!.devtools.setup(context);
    expect(setup).toHaveBeenCalledOnce();
    expect(setup).toHaveBeenCalledWith(context);
  });

  test.each([
    [
      "object then array",
      { resolve: { alias: { "@a": "/a", "@shared": "/first" } } },
      {
        resolve: {
          alias: [
            { find: "@b", replacement: "/b" },
            { find: "@shared", replacement: "/second" },
          ],
        },
      },
      [
        { find: "@b", replacement: "/b" },
        { find: "@shared", replacement: "/second" },
        { find: "@a", replacement: "/a" },
        { find: "@shared", replacement: "/first" },
      ],
    ],
    [
      "array then object",
      {
        resolve: {
          alias: [
            { find: "@b", replacement: "/b" },
            { find: "@shared", replacement: "/second" },
          ],
        },
      },
      { resolve: { alias: { "@a": "/a", "@shared": "/first" } } },
      [
        { find: "@a", replacement: "/a" },
        { find: "@shared", replacement: "/first" },
        { find: "@b", replacement: "/b" },
        { find: "@shared", replacement: "/second" },
      ],
    ],
  ])(
    "merges mixed object and array resolve aliases (%s)",
    async (_name, firstConfig, secondConfig, expectedAliases) => {
      const { config } = await resolveWith({
        integrations: [
          { name: "first", config: firstConfig as Integration["config"] },
          { name: "second", config: secondConfig as Integration["config"] },
        ],
      });
      const aliases = config.resolve.alias.filter(
        (alias) => typeof alias.find === "string" && ["@a", "@b", "@shared"].includes(alias.find)
      );
      expect(aliases).toEqual(expectedAliases);
      expect(aliases.find((alias) => alias.find === "@shared")?.replacement).toBe(
        expectedAliases[1]!.replacement
      );
    }
  );

  test("does not mutate integration configs while merging with Vite", async () => {
    const integration: Integration = {
      name: "immutable",
      config: {
        build: { rollupOptions: { input: "entry.js" } },
        environments: {
          customEnv: {
            build: { rollupOptions: { external: ["external-pkg"] } },
          },
        },
      } as Integration["config"],
    };
    const original = structuredClone(integration.config);
    const { config } = await resolveWith({ integrations: [integration] });
    expect(integration.config).toEqual(original);
    expect(config.build.rollupOptions?.input).toBe("entry.js");
    expect(config.environments.customEnv?.build?.rollupOptions?.external).toContain("external-pkg");
  });

  test.each([
    ["apply: build", devToolsPlugin("build")],
    ["apply: () => false", devToolsPlugin(() => false)],
  ])("ignores excluded root DevTools plugin (%s)", async (_name, rootPlugin) => {
    const collect = vi.fn();
    const setup = vi.fn();
    const { bridge, config } = await resolveWith({
      before: [rootPlugin],
      integrations: [
        {
          name: "excluded-root",
          config: {
            define: { EXCLUDED_ROOT: "true" },
            resolve: { alias: { "@excluded": "/excluded" } },
          },
          devtools: { setup },
        },
      ],
      collect,
    });
    expect(collect).not.toHaveBeenCalled();
    expect(config.define?.EXCLUDED_ROOT).toBeUndefined();
    expect(config.resolve.alias.some((alias) => alias.find === "@excluded")).toBe(false);
    await bridge?.devtools.setup({ docks: { register: vi.fn() } });
    expect(setup).not.toHaveBeenCalled();
  });

  test.each([
    ["apply: serve", devToolsPlugin("serve")],
    ["apply: () => true", devToolsPlugin(() => true)],
    ["apply: undefined", devToolsPlugin()],
  ])("activates active root DevTools plugin (%s)", async (_name, rootPlugin) => {
    const collect = vi.fn();
    const setup = vi.fn();
    const { bridge, config } = await resolveWith({
      before: [rootPlugin],
      integrations: [
        {
          name: "active-root",
          config: { define: { ACTIVE_ROOT: "true" } },
          devtools: { setup },
        },
      ],
      collect,
    });
    expect(bridge).toBeDefined();
    expect(collect).toHaveBeenCalledOnce();
    expect(config.define?.ACTIVE_ROOT).toBe("true");
    const context = { docks: { register: vi.fn() } };
    await bridge!.devtools.setup(context);
    expect(setup).toHaveBeenCalledWith(context);
  });

  test("passes the config and environment unchanged to the root plugin apply predicate", async () => {
    const apply = vi.fn(() => true);
    const { bridge } = await resolveWith({
      before: [devToolsPlugin(apply)],
      integrations: [{ name: "predicate", devtools: { setup: vi.fn() } }],
    });
    apply.mockClear();
    const env = {
      command: "serve",
      mode: "staging",
      isSsrBuild: false,
      isPreview: false,
    } as ConfigEnv;
    const config = {
      root: rootDir,
      mode: "staging",
      define: { PREDICATE: "true" },
      plugins: [devToolsPlugin(apply)],
    } as UserConfig;
    await invokeConfig(bridge!, config, env);
    expect(apply).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledWith({ ...config, mode: env.mode }, env);
  });

  test.each([true, { enabled: true }])("honors explicit DevTools option %j", async (devtools) => {
    const collect = vi.fn();
    const { bridge } = await resolveWith({
      collect,
      config: { devtools } as InlineConfig,
    });
    expect(bridge).toBeDefined();
    expect(collect).toHaveBeenCalledOnce();
  });

  test.each([
    ["default", undefined, false],
    ["explicit false", false, true],
    ["disabled object", { enabled: false }, true],
  ])("keeps %s inert", async (_name, devtools, withPlugin) => {
    const setup = vi.fn();
    const { bridge, collect, config } = await resolveWith({
      integrations: [{ name: "inert", config: { define: { INERT: "true" } }, devtools: { setup } }],
      before: withPlugin ? [devToolsPlugin()] : [],
      config: devtools === undefined ? {} : ({ devtools } as InlineConfig),
    });
    expect(collect).not.toHaveBeenCalled();
    expect(config.define?.INERT).toBeUndefined();
    expect(config.plugins.some((plugin) => plugin.name === "nitro:init")).toBe(true);
    await bridge?.devtools.setup({ docks: { register: vi.fn() } });
    expect(setup).not.toHaveBeenCalled();
  });

  test.each([
    ["build", "build", false, "nitro:prepare"],
    ["preview", "serve", true, "nitro:preview"],
  ] as const)("excludes %s", async (_name, command, isPreview, expectedPlugin) => {
    const setup = vi.fn();
    const { bridge, collect, config } = await resolveWith({
      integrations: [{ name: "excluded", devtools: { setup } }],
      command,
      isPreview,
    });
    expect(bridge).toBeUndefined();
    expect(config.plugins.some((plugin) => plugin.name === expectedPlugin)).toBe(true);
    expect(collect).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();
  });

  test("skips registration when Nitro dev is false", async () => {
    const provided = await createNitro({ rootDir, dev: false });
    instances.add(provided);
    const collect = vi.fn();
    provided.hooks.hook("vite:devtools", collect);
    const config = await resolveConfig(
      {
        root: rootDir,
        configFile: false,
        logLevel: "silent",
        plugins: [devToolsPlugin(), nitro({ _nitro: provided })],
      },
      "serve"
    );
    expect(requireBridge(config)).toBeDefined();
    expect(collect).not.toHaveBeenCalled();
  });

  test("does not collect while Vite config is pending", async () => {
    const collect = vi.fn();
    await resolveWith({ collect, config: { pending: true } as InlineConfig });
    expect(collect).not.toHaveBeenCalled();
  });

  test("collects once across repeated config processing", async () => {
    const collect = vi.fn();
    const { bridge, collect: hook, inlineConfig } = await resolveWith({ collect });
    expect(hook).toHaveBeenCalledOnce();
    await Promise.all([invokeConfig(bridge!, inlineConfig), invokeConfig(bridge!, inlineConfig)]);
    expect(hook).toHaveBeenCalledOnce();
    expect(collect).toHaveBeenCalledOnce();
  });

  test("propagates setup exceptions without reordering or swallowing them", async () => {
    const error = new Error("integration failed");
    const first = vi.fn();
    const third = vi.fn();
    const { bridge } = await resolveWith({
      integrations: [
        { name: "first", devtools: { setup: first } },
        {
          name: "second",
          devtools: {
            setup: async () => {
              throw error;
            },
          },
        },
        { name: "third", devtools: { setup: third } },
      ],
    });
    const context = { docks: { register: vi.fn() } };
    await expect(bridge!.devtools.setup(context)).rejects.toBe(error);
    expect(first).toHaveBeenCalledWith(context);
    expect(third).not.toHaveBeenCalled();
  });
});
