import type { Nitro } from "nitro/types";
import type {
  ConfigContext,
  ParsedCloudflareConfig,
  ParsedContainerConfig,
  ParsedSettings,
  ParsedWorkerConfig,
} from "@cloudflare/config";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolveModulePath } from "exsolve";
import { resolve } from "pathe";
import { importDep } from "../../utils/dep.ts";
import { generateWorkerName } from "./utils.ts";

type CloudflareConfigModule = typeof import("@cloudflare/config");

type WorkerConfig = Omit<ParsedWorkerConfig, "entrypoint">;

export interface BuildOutputConfig {
  cf: CloudflareConfigModule;
  settings: ParsedSettings;
  buildContext: ConfigContext;
  worker: WorkerConfig;
  containers: ParsedContainerConfig[];
}

const CONFIG_FILENAME = "cloudflare.config.ts";
// Exported by the Worker entry (`runtime/_durable.ts`)
const DURABLE_CLASS = "$DurableObject";
const WRANGLER_CONFIG_FILENAMES = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"];

const _configs = new WeakMap<Nitro, BuildOutputConfig>();

/** Load and validate `cloudflare.config.ts` (evaluated for the build mode) before building. */
export async function loadBuildOutputConfig(nitro: Nitro): Promise<void> {
  const cf = await importCloudflareConfig(nitro);
  const buildContext = resolveBuildContext(nitro);

  let settings: ParsedSettings = {};
  let worker: WorkerConfig;
  let containers: ParsedContainerConfig[] = [];
  const parsed = await parseConfigFile(nitro, cf, buildContext);
  if (parsed) {
    const { worker: parsedWorker, containers: parsedContainers = [], ...parsedSettings } = parsed;
    const { entrypoint, ...workerConfig } = parsedWorker;
    if (entrypoint !== undefined) {
      nitro.logger.warn(
        `[cloudflare] Worker \`entrypoint\` in \`${CONFIG_FILENAME}\` is ignored: Nitro builds the Worker bundle.`
      );
    }
    assertDurableObjectExports(workerConfig);
    warnUnusedContainers(nitro, workerConfig, parsedContainers);
    settings = parsedSettings;
    worker = workerConfig;
    containers = parsedContainers;
  } else {
    worker = {
      name: await generateWorkerName(nitro),
      compatibilityDate:
        nitro.options.compatibilityDate.cloudflare || nitro.options.compatibilityDate.default,
    };
    nitro.logger.info(`Using auto generated worker name: \`${worker.name}\``);
  }

  warnIgnoredWranglerConfig(nitro);

  _configs.set(nitro, { cf, settings, buildContext, worker, containers });
}

/**
 * `cloudflare.config.ts` (evaluated for the dev mode) as a raw Wrangler config, for the miniflare
 * dev runner. `undefined` when the project has no `cloudflare.config.ts`.
 */
export async function loadDevWranglerConfig(
  nitro: Nitro
): Promise<Record<string, unknown> | undefined> {
  if (!hasCloudflareConfig(nitro.options.rootDir)) {
    return;
  }
  const cf = await importCloudflareConfig(nitro);
  const parsed = await parseConfigFile(nitro, cf, {
    ...resolveBuildContext(nitro),
    isPreview: false,
  });
  return (
    parsed &&
    (cf.convertToWranglerConfig({
      ...parsed,
      worker: withDurableWebSocket(nitro, parsed.worker),
    }) as Record<string, unknown>)
  );
}

export function hasCloudflareConfig(rootDir: string): boolean {
  return existsSync(resolve(rootDir, CONFIG_FILENAME));
}

/**
 * The Build Output config with what Nitro adds to the Worker config (ASSETS binding, cron
 * triggers), once modules are done updating the build options. Validated again as a whole
 * (resource relationships included), as `@cloudflare/vite-plugin` does with its `config` option.
 */
export function resolveBuildOutputConfig(nitro: Nitro): BuildOutputConfig {
  const config = _configs.get(nitro);
  if (!config) {
    throw new Error("[cloudflare] The Build Output config has not been loaded.");
  }
  const result = config.cf.CloudflareConfigSchema.safeParse({
    ...config.settings,
    worker: withNitroConfig(nitro, config.worker),
    containers: config.containers,
  });
  if (!result.success) {
    throw new Error(
      `[cloudflare] Invalid config with the additions of Nitro:\n${formatIssues(result.error.issues)}`
    );
  }
  const { worker, containers = [], ...settings } = result.data;
  return { ...config, settings, worker: worker!, containers };
}

export function formatIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues
    .map((issue) => `  - ${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
    .join("\n");
}

/**
 * Import `@cloudflare/config`, preferring the version `cf` depends on, so that the config is
 * validated like the CLI that deploys it.
 */
async function importCloudflareConfig(nitro: Nitro): Promise<CloudflareConfigModule> {
  let cf: CloudflareConfigModule | undefined;
  if (!nitro.options.deps?.paths?.["@cloudflare/config"]) {
    const cfPkg = resolveModulePath("cf/package.json", { from: nitro.options.rootDir, try: true });
    const entry =
      cfPkg && resolveModulePath("@cloudflare/config", { from: pathToFileURL(cfPkg), try: true });
    if (entry) {
      cf = await import(pathToFileURL(entry).href);
    }
  }
  cf ??= await importDep({
    id: "@cloudflare/config",
    dir: nitro.options.rootDir,
    deps: nitro.options.deps,
  });
  // Pre-releases of `cf` have another config API and Build Output version
  if (!cf.BuildOutputRootConfigSchema) {
    throw new Error(
      "[cloudflare] The installed `cf` (or `@cloudflare/config`) is a pre-release that is not supported. Update `cf` to version 1.0 or later."
    );
  }
  return cf;
}

function resolveBuildContext(nitro: Nitro): ConfigContext {
  return {
    isPreview: process.env.CLOUDFLARE_PREVIEW_BUILD === "true",
    mode:
      nitro.options.cloudflare?.mode ||
      nitro.options._vite?.mode ||
      nitro.options.envName ||
      undefined,
  };
}

function withNitroConfig(nitro: Nitro, config: WorkerConfig): WorkerConfig {
  // Static builds have no Worker script to bind assets to or trigger
  if (nitro.options.static) {
    return config;
  }

  const env = { ...config.env };
  if (!Object.values(env).some((binding) => binding.type === "assets")) {
    env.ASSETS = { type: "assets" };
  }

  const triggers = [...(config.triggers || [])];
  if (nitro.options.experimental.tasks) {
    for (const schedule of Object.keys(nitro.options.scheduledTasks || {})) {
      if (!triggers.some((t) => t.type === "scheduled" && t.schedule === schedule)) {
        triggers.push({ type: "scheduled", schedule });
      }
    }
  }

  return withDurableWebSocket(nitro, { ...config, env, triggers: nonEmpty(triggers) });
}

/**
 * Declare the `$DurableObject` class of the Worker entry (namespace and binding), so that crossws
 * forwards WebSocket upgrades to a single instance of it (shared pub/sub, hibernation). A
 * `$DurableObject` export or binding declared in `cloudflare.config.ts` is kept as is (e.g. a
 * `state: "deleted"` export to retire it).
 */
function withDurableWebSocket<T extends WorkerConfig>(nitro: Nitro, config: T): T {
  const websocket = nitro.options.features.websocket ?? nitro.options.experimental.websocket;
  if (
    !websocket ||
    !config.name ||
    config.exports?.[DURABLE_CLASS] ||
    config.env?.[DURABLE_CLASS]
  ) {
    return config;
  }
  return {
    ...config,
    env: {
      ...config.env,
      [DURABLE_CLASS]: { type: "durable-object", worker: config.name, exportName: DURABLE_CLASS },
    },
    exports: { ...config.exports, [DURABLE_CLASS]: { type: "durable-object", storage: "sqlite" } },
  };
}

function nonEmpty<T>(array: T[]): T[] | undefined {
  return array.length > 0 ? array : undefined;
}

export function warnIgnoredWranglerConfig(nitro: Nitro) {
  const sources = WRANGLER_CONFIG_FILENAMES.filter((file) =>
    existsSync(resolve(nitro.options.rootDir, file))
  ).map((file) => `\`${file}\``);
  if (Object.keys(nitro.options.cloudflare?.wrangler || {}).length > 0) {
    sources.push("`cloudflare.wrangler` (set by config or modules)");
  }
  if (sources.length > 0) {
    nitro.logger.warn(
      `[cloudflare] Wrangler config in ${sources.join(", ")} is ignored by the \`cloudflare\` preset. Configure the Worker in \`${CONFIG_FILENAME}\` instead.`
    );
  }
}

/**
 * Durable Objects of the Worker itself must be declared in `exports` (`cf` only checks it when
 * uploading), e.g. `$DurableObject` for WebSockets.
 */
function assertDurableObjectExports(worker: WorkerConfig) {
  for (const [name, binding] of Object.entries(worker.env || {})) {
    if (binding.type !== "durable-object" || binding.worker !== worker.name) {
      continue;
    }
    const declared = worker.exports?.[binding.exportName];
    const live =
      declared?.type === "durable-object" &&
      (!declared.state || declared.state === "created" || declared.state === "expecting-transfer");
    if (!live) {
      throw new Error(
        `[cloudflare] \`env.${name}\` in \`${CONFIG_FILENAME}\` binds the Durable Object \`${binding.exportName}\` of this Worker, but it is not declared in \`exports\`. Add \`exports: { ${JSON.stringify(binding.exportName)}: { type: "durable-object", storage: "sqlite" } }\` to the Worker.`
      );
    }
  }
}

// `cf` deploys a Container only through the Durable Object export that references it
function warnUnusedContainers(
  nitro: Nitro,
  worker: WorkerConfig,
  containers: ParsedContainerConfig[]
) {
  const used = new Set(
    Object.values(worker.exports || {}).map((value) =>
      value.type === "durable-object" && "container" in value ? value.container : undefined
    )
  );
  for (const { name } of containers) {
    if (!used.has(name)) {
      nitro.logger.warn(
        `[cloudflare] Container \`${name}\` in \`${CONFIG_FILENAME}\` is not referenced by a Durable Object in \`exports\` and will not be deployed.`
      );
    }
  }
}

async function parseConfigFile(
  nitro: Nitro,
  cf: CloudflareConfigModule,
  context: ConfigContext
): Promise<(ParsedCloudflareConfig & { worker: ParsedWorkerConfig }) | undefined> {
  const configPath = resolve(nitro.options.rootDir, CONFIG_FILENAME);
  if (!existsSync(configPath)) {
    return;
  }
  // Throws a `ConfigValidationError` (with a message listing the issues) for an invalid config
  const { config } = await cf.loadAndParseConfig(configPath, context);
  const { worker } = config;
  if (!worker) {
    throw new Error(
      `[cloudflare] \`${CONFIG_FILENAME}\` must define a Worker using the \`worker\` property.`
    );
  }
  return { ...config, worker };
}
