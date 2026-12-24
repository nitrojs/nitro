import type { Nitro } from "nitro/types";
import type { WranglerConfig, CloudflarePagesRoutes } from "./types.ts";
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { writeFile } from "../_utils/fs.ts";
import { parseTOML, parseJSONC } from "confbox";
import { readGitConfig, readPackageJSON } from "pkg-types";
import { defu } from "defu";
import { glob } from "tinyglobby";
import { compareRoutes } from "rou3";
import { dirname, extname, join, relative, resolve } from "pathe";
import {
  joinURL,
  withLeadingSlash,
  withTrailingSlash,
  withoutLeadingSlash,
  withoutTrailingSlash,
} from "ufo";
import { unenvCfNodeCompat } from "./unenv/preset.ts";
import { getFileHeaders, getPublicAssetCorsHeaders } from "../_utils/cors.ts";
import {
  findSelfRedirectTarget,
  findShadowedRoute,
  hasHeaders,
  isWritableRedirect,
  parseRouteKey,
  routeToSplat,
  skipUnsupportedRoute,
  sortRoutes,
} from "../_utils/routes.ts";
import { extendEnv } from "../../build/env.ts";
import { findWranglerConfig, hasParentWranglerConfig } from "../../utils/wrangler.ts";

// https://github.com/nitrojs/nitro/issues/4527
const NODEJS_COMPAT_SUPPORTED_FROM_DATE = "2024-09-23";
const NODEJS_COMPAT_DEFAULT_ON_DATE = "2026-08-04";

// `:splat` or `:name` in a `_headers` value, replaced with what the path of the rule matched
const HEADER_PLACEHOLDER_RE = /:[A-Za-z]\w*/;

// Browsers ignore these when they have several values, which is never safer than any one of them
const SINGLE_VALUE_HEADERS = new Set([
  "cross-origin-embedder-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
]);

export async function writeCFRoutes(nitro: Nitro) {
  const _cfPagesConfig = nitro.options.cloudflare?.pages || {};
  const routes: CloudflarePagesRoutes = {
    version: _cfPagesConfig.routes?.version || 1,
    include: _cfPagesConfig.routes?.include || ["/*"],
    exclude: _cfPagesConfig.routes?.exclude || [],
  };

  const writeRoutes = () =>
    writeFile(
      resolve(nitro.options.output.dir, "_routes.json"),
      JSON.stringify(routes, undefined, 2),
      nitro.logger
    );

  if (_cfPagesConfig.defaultRoutes === false) {
    await writeRoutes();
    return;
  }

  // Exclude public assets from hitting the worker
  const explicitPublicAssets = nitro.options.publicAssets.filter((dir, index, array) => {
    if (dir.fallthrough || !dir.baseURL) {
      return false;
    }

    const normalizedBase = withoutLeadingSlash(dir.baseURL);

    return !array.some(
      (otherDir, otherIndex) =>
        otherIndex !== index &&
        normalizedBase.startsWith(withoutLeadingSlash(withTrailingSlash(otherDir.baseURL)))
    );
  });

  // Explicit prefixes
  routes.exclude!.push(
    ...explicitPublicAssets
      .map((asset) => joinURL(nitro.options.baseURL, asset.baseURL || "/", "*"))
      .sort(comparePaths)
  );

  // Unprefixed assets
  const publicAssetFiles = await glob("**", {
    cwd: nitro.options.output.dir,
    absolute: false,
    dot: true,
    ignore: [
      "_worker.js",
      "_worker.js.map",
      "nitro.json",
      ...routes.exclude!.map((path) => withoutLeadingSlash(path.replace(/\/\*$/, "/**"))),
    ],
  });
  // Remove index.html or the .html extension to support pages pre-rendering
  routes.exclude!.push(
    ...publicAssetFiles
      .map(
        (i) =>
          withLeadingSlash(i)
            .replace(/\/index\.html$/, "")
            .replace(/\.html$/, "") || "/"
      )
      .sort(comparePaths)
  );

  // Only allow 100 rules in total (include + exclude)
  routes.exclude!.splice(100 - routes.include!.length);

  await writeRoutes();
}

function comparePaths(a: string, b: string) {
  return a.split("/").length - b.split("/").length || a.localeCompare(b);
}

type HeaderBlock = {
  route: string;
  path: string;
  headers: Record<string, string>;
  /** Written headers, and whether each one is detached first */
  written: Map<string, { detach: boolean }>;
};

/**
 * `_headers` lines for the route rules, where the most specific rule wins like at runtime.
 *
 * Cloudflare joins the values of every rule that matches a path, so rules are written from the least
 * to the most specific, and a header that an earlier rule may set is detached (`! name`) first. It is
 * left out when every path of the rule already gets the same value.
 *
 * With `byteOrder`, rules run in byte order of their path instead of file order, like on deployed Workers
 * (not in Miniflare), so `/` before `/*`, and `/p/0` before `/p/:id`. A detach must not remove the value
 * of a more specific rule, or of the user's own `headersFile` (it can be a security policy), so values
 * are joined where such a rule runs first, except for `SINGLE_VALUE_HEADERS`.
 * https://developers.cloudflare.com/workers/static-assets/headers/#detach-a-header
 */
function getRouteRulesHeaders(
  nitro: Nitro,
  opts: { byteOrder?: boolean; headersFile?: string } = {}
): string[] {
  const { baseURL, routeRules } = nitro.options;
  const blocks: HeaderBlock[] = [];

  for (const route of sortRoutes(Object.keys(routeRules)).reverse()) {
    if (
      !hasHeaders(routeRules[route]) ||
      skipUnsupportedRoute(nitro, { route, file: "_headers" })
    ) {
      continue;
    }
    const path = routeToSplat(route);
    const headers = Object.fromEntries(
      Object.entries({ ...routeRules[route].headers }).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ])
    );
    const written: HeaderBlock["written"] = new Map();
    // Most specific first
    const overlapping = blocks
      .filter((rule) => /[*:]/.test(rule.path) && compareRoutes(rule.path, path) !== "disjoint")
      .reverse();
    const fullPath = joinURL(baseURL, path);
    const earlierUserHeaders = new Set(
      opts.byteOrder && opts.headersFile
        ? getFileHeaders(
            opts.headersFile,
            fullPath.replace(/\*$/, "**"),
            (userPath) => userPath < fullPath && !isSplatBase(fullPath, userPath)
          )
        : []
    );
    for (const [name, value] of Object.entries(headers)) {
      const rules = overlapping.filter((rule) => Object.hasOwn(rule.headers, name));
      const covering = rules.findIndex((rule) => splatCovers(rule.path, path));
      if (
        covering !== -1 &&
        !HEADER_PLACEHOLDER_RE.test(value) &&
        rules.slice(0, covering + 1).every((rule) => rule.headers[name] === value)
      ) {
        continue;
      }
      const isJoinable = !SINGLE_VALUE_HEADERS.has(name);
      const outcome = isJoinable ? "Their values are joined" : "The value that runs last is used";
      const isAfterUserRule = earlierUserHeaders.has(name);
      written.set(name, {
        detach: isAfterUserRule ? !isJoinable : rules.length > 0,
      });
      if (isAfterUserRule && (rules.length > 0 || !isJoinable)) {
        nitro.logger.warn(
          `Your \`_headers\` file sets the \`${name}\` header for a path that Cloudflare Workers applies before route rule \`${route}\`, so it cannot replace the one of the route rule for static assets. ${outcome} instead.`
        );
      }
      const later = opts.byteOrder
        ? rules.filter(
            (rule) => rule.written.has(name) && path <= rule.path && !isSplatBase(rule.path, path)
          )
        : [];
      for (const rule of later) {
        rule.written.get(name)!.detach = !isJoinable;
      }
      if (later.length > 0) {
        nitro.logger.warn(
          `The \`${name}\` header of route rule \`${route}\` cannot replace the one of \`${later[0]!.route}\` for static assets, as Cloudflare Workers applies \`_headers\` rules in alphabetical order. ${outcome} instead. The Nitro runtime is not affected.`
        );
      }
    }
    blocks.push({ route, path, headers, written });
  }

  return blocks
    .filter(({ written }) => written.size > 0)
    .flatMap(({ path, headers, written }) => [
      joinURL(baseURL, path),
      ...[...written].flatMap(([name, { detach }]) => [
        ...(detach ? [`  ! ${name}`] : []),
        `  ${name}: ${headers[name]}`,
      ]),
    ]);
}

/**
 * Whether a `/*` rule applies to every path of `path`. Unlike in rou3, `/foo/*` does not match `/foo`
 * in `_headers`.
 */
function splatCovers(splat: string, path: string): boolean {
  if (!splat.endsWith("/*")) {
    return false;
  }
  const comparison = compareRoutes(requireSplat(splat), requireSplat(path));
  return comparison === "equal" || comparison === "superset";
}

/** Whether `path` only matches the base of a `/*` rule (`/foo` for `/foo/*`), which it does not apply to. */
function isSplatBase(splat: string, path: string): boolean {
  try {
    return (
      !path.endsWith("/") && compareRoutes(requireSplat(splat), requireSplat(path)) === "disjoint"
    );
  } catch {
    return false; // Not a valid route pattern (user `_headers`)
  }
}

function requireSplat(path: string): string {
  return path.replace(/(.)\/\*$/, "$1/**:_");
}

/**
 * Write `_headers` to `public` (the public dir), `output` (the output dir) or `assets`: the root of
 * the static assets directory, where Cloudflare reads it on Workers. With a baseURL, the user's own
 * `_headers` is copied under it in the public dir, so it is moved from there.
 */
export async function writeCFHeaders(nitro: Nitro, outdir: "public" | "output" | "assets") {
  const headersPath = join(
    outdir === "assets"
      ? getCFAssetsDir(nitro)
      : outdir === "public"
        ? nitro.options.output.publicDir
        : nitro.options.output.dir,
    "_headers"
  );
  const userHeadersPath =
    outdir === "assets" ? join(nitro.options.output.publicDir, "_headers") : headersPath;

  const headersFile = existsSync(userHeadersPath)
    ? await readFile(userHeadersPath, "utf8")
    : undefined;
  const contents = getRouteRulesHeaders(nitro, { byteOrder: outdir === "assets", headersFile });
  for (const { base, headers } of getPublicAssetCorsHeaders(nitro, { headersFile })) {
    contents.push(
      [
        joinURL(nitro.options.baseURL, base, "*"),
        ...Object.entries(headers).map(([header, value]) => `  ${header}: ${value}`),
      ].join("\n")
    );
  }

  if (headersFile !== undefined) {
    if (userHeadersPath !== headersPath) {
      await rename(userHeadersPath, headersPath);
    }
    if (/^\/\* /m.test(headersFile)) {
      nitro.logger.info(
        "Not adding Nitro fallback to `_headers` (as an existing fallback was found)."
      );
      return;
    }
    nitro.logger.info("Adding Nitro fallback to `_headers` to handle all unmatched routes.");
    // Last, so that generated rules do not detach its headers
    contents.push(headersFile);
  }

  await writeFile(headersPath, contents.join("\n"), nitro.logger);
}

/**
 * Move the user's `_redirects` to the root of the static assets directory, where Cloudflare reads
 * it on Workers (with a baseURL, it is copied under it in the public dir).
 */
export async function moveCFRedirects(nitro: Nitro) {
  const source = join(nitro.options.output.publicDir, "_redirects");
  const target = join(getCFAssetsDir(nitro), "_redirects");
  if (source !== target && existsSync(source)) {
    await rename(source, target);
  }
}

/** Root of the static assets directory: the public dir without its baseURL suffix. */
export function getCFAssetsDir(nitro: Nitro): string {
  const publicDir = withoutTrailingSlash(nitro.options.output.publicDir);
  const base = withoutTrailingSlash(nitro.options.baseURL);
  return base && publicDir.endsWith(base) ? publicDir.slice(0, -base.length) : publicDir;
}

export async function writeCFPagesRedirects(nitro: Nitro) {
  const redirectsPath = join(nitro.options.output.dir, "_redirects");
  const staticFallback = existsSync(join(nitro.options.output.publicDir, "404.html"))
    ? `${joinURL(nitro.options.baseURL, "/*")} ${joinURL(nitro.options.baseURL, "/404.html")} 404`
    : "";
  const contents: string[] = [];

  // Cloudflare also applies `_redirects` to static files, and a splat rule cannot
  // exclude a path: a path rewritten to itself matches before a broader redirect.
  const rewritten = new Set<string>();
  const rewriteToSelf = (from: string) => {
    // A `/**` route also matches its base path, which a `/*` splat does not
    const paths = from.endsWith("/*") && from !== "/*" ? [from.slice(0, -2), from] : [from];
    for (const path of paths) {
      if (!rewritten.has(path)) {
        rewritten.add(path);
        contents.push(`${path}\t${path.replace("*", ":splat")}\t200`);
      }
    }
  };

  // Most specific first, as the first matching rule wins
  const routes = sortRoutes(Object.keys(nitro.options.routeRules));
  const redirects = routes.filter((key) => nitro.options.routeRules[key].redirect);
  const writtenRedirects = redirects.filter((key) => isWritableRedirect(key));
  for (const key of routes) {
    const redirect = nitro.options.routeRules[key].redirect;
    if (redirect === false) {
      // A single-segment `*` is left out, as a `_redirects` splat matches any depth.
      if (
        isWritableRedirect(key) &&
        !parseRouteKey(key).path.split("/").includes("*") &&
        writtenRedirects.some((route) => findShadowedRoute(route, [key]))
      ) {
        rewriteToSelf(joinURL(nitro.options.baseURL, routeToSplat(key)));
      }
      continue;
    }
    if (
      !redirect ||
      skipUnsupportedRoute(nitro, { route: key, file: "_redirects", routes: redirects })
    ) {
      continue;
    }
    const code = redirect.status;
    const from = joinURL(nitro.options.baseURL, routeToSplat(key));
    const target = findSelfRedirectTarget(joinURL(nitro.options.baseURL, key), redirect.to);
    if (target) {
      rewriteToSelf(routeToSplat(target));
    }
    const to = redirect.to.replaceAll("**", ":splat");
    contents.push(`${from}\t${to}\t${code}`);
  }
  contents.push(staticFallback);

  if (existsSync(redirectsPath)) {
    const currentRedirects = await readFile(redirectsPath, "utf8");
    if (/^\/\* /m.test(currentRedirects)) {
      nitro.logger.info(
        "Not adding Nitro fallback to `_redirects` (as an existing fallback was found)."
      );
      return;
    }
    nitro.logger.info("Adding Nitro fallback to `_redirects` to handle all unmatched routes.");
    contents.unshift(currentRedirects);
  }

  await writeFile(redirectsPath, contents.join("\n"), nitro.logger);
}

export async function enableNodeCompat(nitro: Nitro) {
  nitro.options.cloudflare ??= {};

  nitro.options.cloudflare.deployConfig ??= true;
  nitro.options.cloudflare.nodeCompat ??= true;
  if (nitro.options.cloudflare.nodeCompat) {
    nitro.options.rolldownConfig ??= {};
    nitro.options.rolldownConfig.platform ??= "node";
    extendEnv(nitro, unenvCfNodeCompat);
  }
}

// Wrangler accepts comments and trailing commas in both JSON formats
const parseWranglerJSON = (text: string) => parseJSONC(text, { allowTrailingComma: true });

const extensionParsers = {
  ".json": parseWranglerJSON,
  ".jsonc": parseWranglerJSON,
  ".toml": parseTOML,
} as const;

export const CLOUDFLARE_MODULE_COMMANDS = {
  preview: "npx wrangler --cwd ./ dev",
  deploy: "npx wrangler --cwd ./ deploy",
} as const;

export async function readWranglerConfig(
  nitro: Nitro
): Promise<{ configPath?: string; config?: WranglerConfig }> {
  const configPath = await findWranglerConfig(nitro.options.rootDir);
  if (!configPath) {
    return {};
  }
  const userConfigText = await readFile(configPath, "utf8");
  const parser = extensionParsers[extname(configPath) as keyof typeof extensionParsers];
  if (!parser) {
    /* unreachable */
    throw new Error(`Unsupported config file format: ${configPath}`);
  }
  const config = parser(userConfigText) as WranglerConfig;
  return { configPath, config };
}

// https://developers.cloudflare.com/workers/wrangler/configuration/#generated-wrangler-configuration
export async function writeWranglerConfig(nitro: Nitro, cfTarget: "pages" | "module") {
  // Skip if not enabled
  if (!nitro.options.cloudflare?.deployConfig) {
    return;
  }

  // Compute path to generated wrangler.json
  const wranglerConfigDir = nitro.options.output.serverDir;
  const wranglerConfigPath = join(wranglerConfigDir, "wrangler.json");

  // Default configs
  const defaults: WranglerConfig = {};

  // Config overrides
  const overrides: WranglerConfig = {};

  // Compatibility date
  defaults.compatibility_date =
    nitro.options.compatibilityDate.cloudflare || nitro.options.compatibilityDate.default;

  if (cfTarget === "pages") {
    // Pages
    overrides.pages_build_output_dir = relative(wranglerConfigDir, nitro.options.output.dir);
  } else {
    // Modules
    const assetsDirectory = relative(
      wranglerConfigDir,
      resolve(
        nitro.options.output.publicDir,
        "../".repeat(nitro.options.baseURL.split("/").filter(Boolean).length)
      )
    );
    if (nitro.options.static) {
      // No worker script is emitted; `main` and `assets.binding` only apply
      // when there is one. https://developers.cloudflare.com/workers/static-assets/
      overrides.assets = { directory: assetsDirectory };
    } else {
      overrides.main = relative(
        wranglerConfigDir,
        join(nitro.options.output.serverDir, "index.mjs")
      );
      overrides.assets = {
        binding: "ASSETS",
        directory: assetsDirectory,
      };
    }
  }

  // Read user config
  const { configPath: userConfigPath, config: userConfig = {} } = await readWranglerConfig(nitro);

  // Nitro context config (from frameworks and modules)
  const ctxConfig = nitro.options.cloudflare?.wrangler || {};

  // `main` can point to the server entry, so `wrangler types` can type Durable Object bindings
  const mainIsServerEntry =
    !!userConfig.main &&
    !!nitro.options.serverEntry &&
    resolve(dirname(userConfigPath!), userConfig.main) === nitro.options.serverEntry.handler;

  // Validate and warn about overrides
  for (const key in overrides) {
    if (key === "main" && mainIsServerEntry) {
      continue;
    }
    let conflict: "ctx" | "user" | undefined;
    if (key === "assets") {
      conflict = findAssetsConflict(overrides.assets!, ctxConfig.assets, userConfig.assets, {
        generatedDir: wranglerConfigDir,
        userDir: userConfigPath ? dirname(userConfigPath) : nitro.options.rootDir,
      });
    } else if (key in ctxConfig) {
      conflict = "ctx";
    } else if (key in userConfig) {
      conflict = "user";
    }
    if (conflict) {
      nitro.logger.warn(
        `[cloudflare] Wrangler config \`${key}\`${conflict === "ctx" ? " set by config or modules" : ""} is overridden and will be ignored.`
      );
    }
  }

  // (first argument takes precedence)
  const wranglerConfig = mergeWranglerConfig(
    overrides,
    ctxConfig,
    userConfig,
    defaults
  ) as WranglerConfig;

  // Name is required
  if (!wranglerConfig.name) {
    wranglerConfig.name = await generateWorkerName(nitro)!;
    nitro.logger.info(`Using auto generated worker name: \`${wranglerConfig.name}\``);
  }

  // Compatibility flags
  wranglerConfig.compatibility_flags ??= [];
  if (
    nitro.options.cloudflare?.nodeCompat &&
    wranglerConfig.compatibility_date &&
    wranglerConfig.compatibility_date >= NODEJS_COMPAT_SUPPORTED_FROM_DATE &&
    wranglerConfig.compatibility_date < NODEJS_COMPAT_DEFAULT_ON_DATE &&
    !wranglerConfig.compatibility_flags.includes("nodejs_compat")
  ) {
    wranglerConfig.compatibility_flags.push("nodejs_compat");
  }

  if (cfTarget === "module" && !nitro.options.static) {
    // Avoid double bundling
    if (wranglerConfig.no_bundle === undefined) {
      wranglerConfig.no_bundle = true;
    }

    // Scan all server/ chunks
    wranglerConfig.rules ??= [];
    if (!wranglerConfig.rules.some((rule) => rule.type === "ESModule")) {
      wranglerConfig.rules.push({
        type: "ESModule",
        globs: ["**/*.mjs", "**/*.js"],
      });
    }
  }

  // Nitro Tasks cron triggers
  if (
    nitro.options.experimental.tasks &&
    Object.keys(nitro.options.scheduledTasks || {}).length > 0 &&
    cfTarget !== "pages"
  ) {
    const schedules = Object.keys(nitro.options.scheduledTasks!);
    wranglerConfig.triggers = defu(wranglerConfig.triggers, { crons: [] });
    const existingCrons = new Set(wranglerConfig.triggers!.crons);
    for (const schedule of schedules) {
      if (!existingCrons.has(schedule)) {
        wranglerConfig.triggers!.crons!.push(schedule);
      }
    }
  }

  // Write wrangler.json
  await writeFile(wranglerConfigPath, JSON.stringify(wranglerConfig, null, 2), nitro.logger);

  const configPath = join(nitro.options.rootDir, ".wrangler/deploy/config.json");

  await writeFile(
    configPath,
    JSON.stringify({
      configPath: relative(dirname(configPath), wranglerConfigPath),
    }),
    nitro.logger
  );
}

// https://github.com/nitrojs/nitro/issues/5147
// Point deploy at the generated `wrangler.json` instead of relying on `.wrangler/deploy/config.json`,
// which fails when a parent directory has a Wrangler config or `.output` is deployed standalone.
// Preview keeps `--cwd ./` by default (preserving `<rootDir>/.dev.vars` and `.wrangler/state`),
// and switches to `--config` with `--persist-to .wrangler/state` when a parent directory has a
// Wrangler config and `rootDir` does not (where Wrangler rejects the redirect).
export async function setupWranglerCommands(nitro: Nitro) {
  if (!nitro.options.cloudflare?.deployConfig) {
    return;
  }
  const wranglerConfigPath = join(nitro.options.output.serverDir, "wrangler.json");
  // Commands are split on spaces, so a path with one keeps the default command
  const deployPath = relative(nitro.options.output.dir, wranglerConfigPath);
  const previewPath = relative(nitro.options.rootDir, wranglerConfigPath);
  // `./` resolves to `output.dir` when deploy commands run
  if (
    nitro.options.commands.deploy === CLOUDFLARE_MODULE_COMMANDS.deploy &&
    !/\s/.test(deployPath)
  ) {
    nitro.options.commands.deploy = `npx wrangler deploy --config ./${deployPath}`;
  }
  if (
    nitro.options.commands.preview === CLOUDFLARE_MODULE_COMMANDS.preview &&
    !/\s/.test(previewPath) &&
    !(await findWranglerConfig(nitro.options.rootDir)) &&
    (await hasParentWranglerConfig(nitro.options.rootDir))
  ) {
    nitro.options.commands.preview = `npx wrangler dev --config ${previewPath} --persist-to .wrangler/state`;
  }
}

// Wrangler rejects duplicate binding names, so binding lists are merged instead of
// concatenated: the first source's entry wins and the others fill its missing fields.
// Other arrays, such as `vars` values and `rules`, keep the default concatenation.
const BINDING_LIST_KEYS = [
  "kv_namespaces",
  "r2_buckets",
  "d1_databases",
  "vectorize",
  "ai_search_namespaces",
  "ai_search",
  "agent_memory",
  "hyperdrive",
  "services",
  "analytics_engine_datasets",
  "workflows",
  "mtls_certificates",
  "dispatch_namespaces",
  "pipelines",
  "secrets_store_secrets",
  "artifacts",
  "unsafe_hello_world",
  "flagship",
  "realtimekit",
  "worker_loaders",
  "vpc_services",
  "vpc_networks",
  "oidc_tokens",
  "k2",
  "federated_credentials",
] as const;

const NAME_LIST_KEYS = ["send_email", "ratelimits"] as const;

const NESTED_BINDING_LISTS = [
  { parent: "durable_objects", child: "bindings", idKey: "name" },
  { parent: "unsafe", child: "bindings", idKey: "name" },
  { parent: "logfwdr", child: "bindings", idKey: "name" },
  { parent: "queues", child: "producers", idKey: "binding" },
] as const;

function mergeListById(entries: unknown[], idKey: "binding" | "name") {
  if (!entries.every((entry: any) => typeof entry?.[idKey] === "string")) {
    return entries;
  }
  const merged = new Map<string, Record<string, any>>();
  for (const entry of entries as Record<string, any>[]) {
    const id = entry[idKey] as string;
    const existing = merged.get(id);
    merged.set(id, existing ? defu(existing, entry) : entry);
  }
  return [...merged.values()];
}

// Copies every visited container, so merging does not change the input configs.
function mergeBindingLists(config: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = { ...config };
  for (const key of BINDING_LIST_KEYS) {
    if (Array.isArray(result[key])) {
      result[key] = mergeListById(result[key], "binding");
    }
  }
  for (const key of NAME_LIST_KEYS) {
    if (Array.isArray(result[key])) {
      result[key] = mergeListById(result[key], "name");
    }
  }
  for (const { parent, child, idKey } of NESTED_BINDING_LISTS) {
    const node = result[parent];
    if (node && typeof node === "object" && !Array.isArray(node) && Array.isArray(node[child])) {
      result[parent] = { ...node, [child]: mergeListById(node[child], idKey) };
    }
  }
  // `previews` is a configuration section, not a map of named sections.
  const previews = result.previews;
  if (previews && typeof previews === "object" && !Array.isArray(previews)) {
    result.previews = mergeBindingLists(previews as Record<string, any>);
  }
  const env = result.env;
  if (env && typeof env === "object" && !Array.isArray(env)) {
    result.env = Object.fromEntries(
      Object.entries(env).map(([name, section]) => [
        name,
        section && typeof section === "object" && !Array.isArray(section)
          ? mergeBindingLists(section as Record<string, any>)
          : section,
      ])
    );
  }
  return result;
}

const mergeWranglerConfigRaw = defu as unknown as (
  ...configs: Record<string, any>[]
) => Record<string, any>;

export function mergeWranglerConfig<T extends Record<string, any>[]>(...configs: T): T[0] {
  return mergeBindingLists(mergeWranglerConfigRaw(...configs)) as T[0];
}

async function generateWorkerName(nitro: Nitro) {
  const gitConfig = await readGitConfig(nitro.options.rootDir).catch(() => undefined);
  const gitRepo = gitConfig?.remote?.origin?.url
    ?.replace(/\.git$/, "")
    .match(/[/:]([^/]+\/[^/]+)$/)?.[1];
  const pkgJSON = await readPackageJSON(nitro.options.rootDir).catch(() => undefined);
  const pkgName = pkgJSON?.name;
  const subpath = relative(nitro.options.workspaceDir, nitro.options.rootDir);
  return `${gitRepo || pkgName}/${subpath}`
    .toLowerCase()
    .replace(/[^a-zA-Z0-9-]/g, "-")
    .replace(/^-+/, "")
    .replace(/-$/, "");
}

type WranglerAssets = NonNullable<WranglerConfig["assets"]>;

// Returns the source of an asset `binding` or `directory` that differs from the generated one.
// Context config is copied into the generated config (relative to `generatedDir`),
// while user config paths are relative to the user wrangler config (`userDir`).
function findAssetsConflict(
  expected: Partial<WranglerAssets>,
  ctxAssets: Partial<WranglerAssets> | undefined,
  userAssets: Partial<WranglerAssets> | undefined,
  opts: { generatedDir: string; userDir: string }
): "ctx" | "user" | undefined {
  for (const field of ["binding", "directory"] as const) {
    // Static builds only generate `directory`
    if (expected[field] === undefined) {
      continue;
    }
    // Context config takes precedence over user config (null means unset in JSON)
    const source = ctxAssets?.[field] == null ? "user" : "ctx";
    const value = (source === "ctx" ? ctxAssets : userAssets)?.[field];
    if (value == null) {
      continue;
    }
    const isConflict =
      field === "directory"
        ? resolve(source === "ctx" ? opts.generatedDir : opts.userDir, value) !==
          resolve(opts.generatedDir, expected.directory!)
        : value !== expected.binding;
    if (isConflict) {
      return source;
    }
  }
}
