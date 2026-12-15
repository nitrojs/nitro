import type { Nitro } from "nitro/types";
import type { WranglerConfig, CloudflarePagesRoutes } from "./types.ts";
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { relative, dirname, extname } from "node:path";
import { writeFile } from "../_utils/fs.ts";
import { parseTOML, parseJSONC } from "confbox";
import { readGitConfig, readPackageJSON, findNearestFile } from "pkg-types";
import { createDefu, defu } from "defu";
import { glob } from "tinyglobby";
import { join, resolve } from "pathe";
import {
  joinURL,
  withLeadingSlash,
  withTrailingSlash,
  withoutLeadingSlash,
  withoutTrailingSlash,
} from "ufo";
import { unenvCfNodeCompat } from "./unenv/preset.ts";
import { getPublicAssetCorsHeaders } from "../_utils/cors.ts";
import {
  findShadowedRoute,
  hasHeaders,
  isSplatExpressible,
  parseRouteKey,
  routeToSplat,
  skipUnsupportedRoute,
  sortRoutes,
} from "../_utils/routes.ts";
import { extendEnv } from "../../build/env.ts";

// https://github.com/nitrojs/nitro/issues/4527
const NODEJS_COMPAT_SUPPORTED_FROM_DATE = "2024-09-23";
const NODEJS_COMPAT_DEFAULT_ON_DATE = "2026-08-04";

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
  const contents = [];

  for (const path of sortRoutes(Object.keys(nitro.options.routeRules))) {
    const routeRules = nitro.options.routeRules[path];
    if (!hasHeaders(routeRules) || skipUnsupportedRoute(nitro, { route: path, file: "_headers" })) {
      continue;
    }
    const headers = [
      joinURL(nitro.options.baseURL, routeToSplat(path)),
      ...Object.entries({ ...routeRules.headers }).map(
        ([header, value]) => `  ${header}: ${value}`
      ),
    ].join("\n");

    contents.push(headers);
  }

  const headersFile = existsSync(userHeadersPath)
    ? await readFile(userHeadersPath, "utf8")
    : undefined;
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
    contents.unshift(headersFile);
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
  await writeCFRedirects(nitro, {
    path: join(nitro.options.output.dir, "_redirects"),
    includeFallback: true,
    includeOptOutRewrites: true,
  });
}

/**
 * Generate the route rule redirects in the `_redirects` of the static assets
 * directory, where they also apply to static files that never reach the Worker.
 * The user's own `_redirects` (moved by {@link moveCFRedirects}) comes first and
 * no fallback is written, as the Worker handles the unmatched routes.
 */
export async function writeCFWorkersRedirects(nitro: Nitro) {
  await writeCFRedirects(nitro, {
    path: join(getCFAssetsDir(nitro), "_redirects"),
    includeFallback: false,
    includeOptOutRewrites: false,
    optOutGuard: true,
  });
}

async function writeCFRedirects(
  nitro: Nitro,
  opts: {
    path: string;
    includeFallback: boolean;
    includeOptOutRewrites: boolean;
    optOutGuard?: boolean;
  }
) {
  const redirectsPath = opts.path;
  const staticFallback =
    opts.includeFallback && existsSync(join(nitro.options.output.publicDir, "404.html"))
      ? `${joinURL(nitro.options.baseURL, "/*")} ${joinURL(nitro.options.baseURL, "/404.html")} 404`
      : "";
  const contents: string[] = [];

  // Most specific first, as the first matching rule wins
  const routes = sortRoutes(Object.keys(nitro.options.routeRules));
  const redirects = routes.filter((key) => nitro.options.routeRules[key].redirect);
  const writtenRedirects = opts.includeOptOutRewrites
    ? redirects.filter((key) => isWritableRoute(key))
    : [];
  // `_redirects` cannot exclude a path, so a redirect that matches an opted out
  // route is skipped below (computed first, independently of the declaration order)
  const optOutKeys = opts.optOutGuard
    ? routes.filter((key) => nitro.options.routeRules[key].redirect === false)
    : [];
  // Why a redirect cannot be written because of its destination, or undefined
  // when the destination is expressible in `_redirects`. The runtime still
  // applies such a rule, so a broader rule that would shadow it is skipped too.
  const destinationSkipReason = (key: string, redirect: { to: string }) => {
    const queryIndex = redirect.to.indexOf("?");
    if (queryIndex !== -1) {
      return redirect.to.slice(queryIndex).includes("**") ? "splat-query" : "query";
    }
    const from = joinURL(nitro.options.baseURL, routeToSplat(key));
    const to = redirect.to.replaceAll("**", ":splat");
    const baseFrom = getRedirectBaseSource(key, from);
    const baseTo = baseFrom === undefined ? undefined : getRedirectBaseTarget(redirect.to);
    if (
      matchesGeneratedRule(from, to) ||
      (baseFrom !== undefined && baseTo !== undefined && matchesGeneratedRule(baseFrom, baseTo))
    ) {
      return "self-match";
    }
    return undefined;
  };
  const destinationSkippedKeys = routes.filter((key) => {
    const redirect = nitro.options.routeRules[key].redirect;
    return redirect && destinationSkipReason(key, redirect);
  });
  for (const key of routes) {
    const redirect = nitro.options.routeRules[key].redirect;
    if (redirect === false) {
      // Cloudflare also applies `_redirects` to static files, and a splat rule cannot
      // exclude a path: rewrite an opted out path to itself, so that it matches first.
      // A single-segment `*` is left out, as a `_redirects` splat matches any depth.
      if (
        opts.includeOptOutRewrites &&
        isWritableRoute(key) &&
        !parseRouteKey(key).path.split("/").includes("*") &&
        writtenRedirects.some((route) => findShadowedRoute(route, [key]))
      ) {
        const from = joinURL(nitro.options.baseURL, routeToSplat(key));
        // A `/**` route also matches its base path, which a `/*` splat does not
        if (from.endsWith("/*") && from !== "/*") {
          const base = from.slice(0, -2);
          contents.push(`${base}\t${base}\t200`);
        }
        contents.push(`${from}\t${from.replace("*", ":splat")}\t200`);
      }
      continue;
    }
    if (
      !redirect ||
      skipUnsupportedRoute(nitro, { route: key, file: "_redirects", routes: redirects })
    ) {
      continue;
    }
    if (opts.optOutGuard) {
      const shadowed = findShadowedRoute(key, optOutKeys);
      if (shadowed) {
        nitro.logger.warn(
          `Skipping route rule \`${key}\` in \`_redirects\`, as it would take precedence over the \`redirect: false\` route rule \`${shadowed}\`. The Nitro runtime still applies both.`
        );
        continue;
      }
    }
    const shadowedSkipped = findShadowedRoute(
      key,
      destinationSkippedKeys.filter((skipped) => skipped !== key)
    );
    if (shadowedSkipped) {
      nitro.logger.warn(
        `Skipping route rule \`${key}\` in \`_redirects\`, as it would take precedence over the route rule \`${shadowedSkipped}\`, which is not written to \`_redirects\` but still applies at runtime.`
      );
      continue;
    }
    const skipReason = destinationSkipReason(key, redirect);
    if (skipReason === "splat-query") {
      nitro.logger.warn(
        `Skipping route rule \`${key}\` in \`_redirects\`, as the splat cannot be escaped in a destination query. The Nitro runtime still applies it.`
      );
      continue;
    }
    if (skipReason === "query") {
      nitro.logger.warn(
        `Skipping route rule \`${key}\` in \`_redirects\`, as a destination query replaces the request query instead of merging it. The Nitro runtime still applies it.`
      );
      continue;
    }
    const code = redirect.status;
    const from = joinURL(nitro.options.baseURL, routeToSplat(key));
    const to = redirect.to.replaceAll("**", ":splat");
    const baseFrom = getRedirectBaseSource(key, from);
    const baseTo = baseFrom === undefined ? undefined : getRedirectBaseTarget(redirect.to);
    if (skipReason === "self-match") {
      nitro.logger.warn(
        `Skipping route rule \`${key}\` in \`_redirects\`, as its destination \`${redirect.to}\` would match the generated rule and redirect again. The Nitro runtime still applies it.`
      );
      continue;
    }
    if (baseFrom !== undefined && baseTo !== undefined) {
      contents.push(`${baseFrom}\t${baseTo}\t${code}`);
    }
    contents.push(`${from}\t${to}\t${code}`);
  }
  if (opts.includeFallback) {
    contents.push(staticFallback);
  }

  if (contents.length === 0) {
    return;
  }

  if (existsSync(redirectsPath)) {
    const currentRedirects = await readFile(redirectsPath, "utf8");
    if (opts.includeFallback) {
      if (/^\/\* /m.test(currentRedirects)) {
        nitro.logger.info(
          "Not adding Nitro fallback to `_redirects` (as an existing fallback was found)."
        );
        return;
      }
      nitro.logger.info("Adding Nitro fallback to `_redirects` to handle all unmatched routes.");
    }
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

export async function readWranglerConfig(
  nitro: Nitro
): Promise<{ configPath?: string; config?: WranglerConfig }> {
  const configPath = await findNearestFile(["wrangler.json", "wrangler.jsonc", "wrangler.toml"], {
    startingFrom: nitro.options.rootDir,
  }).catch(() => undefined);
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

// Wrangler rejects two bindings with the same name, so binding lists are merged by
// `binding` instead of concatenated: the first source's entry wins and the others fill its missing fields.
const mergeWranglerConfig = createDefu((target, key, value) => {
  const current = target[key];
  if (!Array.isArray(value) || !Array.isArray(current)) {
    return false;
  }
  if (![...value, ...current].every((entry) => typeof entry?.binding === "string")) {
    return false;
  }
  const merged = new Map<string, Record<string, unknown>>();
  for (const entry of [...value, ...current]) {
    const existing = merged.get(entry.binding);
    merged.set(entry.binding, existing ? defu(existing, entry) : entry);
  }
  target[key] = [...merged.values()] as typeof current;
  return true;
});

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

// Whether a route rule can be written to `_redirects`: without a method, in a
// path syntax that the file can express (see `skipUnsupportedRoute()`)
function isWritableRoute(route: string): boolean {
  const { path, methods } = parseRouteKey(route);
  return !methods && isSplatExpressible(path, { file: "_redirects" });
}

// A `/**` route also matches its base path, which a `/*` splat rule does not.
function getRedirectBaseSource(key: string, from: string): string | undefined {
  const { path } = parseRouteKey(key);
  return /\/\*\*(?::\w+)?$/.test(path) && from.endsWith("/*") && from !== "/*"
    ? from.slice(0, -2)
    : undefined;
}

function getRedirectBaseTarget(to: string): string {
  return to.endsWith("/**") ? to.slice(0, -3) || "/" : to.replaceAll("**", "");
}

// Whether a generated `_redirects` rule would intercept its own destination.
function matchesGeneratedRule(from: string, to: string): boolean {
  if (!to.startsWith("/") || to.startsWith("//") || to.startsWith("/\\")) {
    return false;
  }
  const path = to.split(/[?#]/)[0];
  const pattern = from
    .split("/")
    .map((segment) => {
      if (segment === "*") {
        return ".*";
      }
      if (/^:[A-Za-z]\w*$/.test(segment)) {
        return "[^/]+";
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return new RegExp(`^${pattern}$`).test(path);
}
