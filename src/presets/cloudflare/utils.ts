import type { Nitro } from "nitro/types";
import type { WranglerConfig, CloudflarePagesRoutes, CloudflareHeaderTreeNode } from "./types.ts";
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
 * Route rules header values as an array of lines for the _headers file.
 */
function getRouteRulesHeaders(nitro: Nitro): string[] {
  const tree: CloudflareHeaderTreeNode = {
    path: "/",
    splatHeaders: undefined,
    headers: undefined,
    children: new Map(),
  };

  for (const [path, routeRules] of Object.entries(nitro.options.routeRules)) {
    if (!hasHeaders(routeRules) || skipUnsupportedRoute(nitro, { route: path, file: "_headers" })) continue;

    const pathParts = path == "/" ? [] : routeToSplat(path).slice(1).split("/");
    let currentNode = tree;
    for (let i = 0; i < pathParts.length; i++) {
      const part = pathParts[i];

      // Don't create a node for trailing splat.
      if (i == pathParts.length-1 && part == "*") break;

      let nextNode = currentNode.children.get(part);
      if (!nextNode) {
        nextNode = {
          path: part == "" ? currentNode.path + "/" : joinURL(currentNode.path, part),
          splatHeaders: undefined,
          headers: undefined,
          children: new Map(),
        };
        currentNode.children.set(part, nextNode);
      }

      currentNode = nextNode;
    }

    const loweredHeaders = Object.fromEntries(
        Object.entries(routeRules.headers || {})
        .map(([header, value]) => [header.toLowerCase(), value])
    );
    if (pathParts.at(-1) === "*") {
      currentNode.splatHeaders = loweredHeaders;
    } else {
      currentNode.headers = loweredHeaders;
    }
  }

  return processHeaderTree(tree, nitro.options.baseURL);
}
/**
 * Filter and format header rules for a path.
 *
 * Skip any values that match what's inherited from an ancestor splat definition, and
 * first detach the parent value where they differ so they aren't concatenated.
 */
function processHeaderValues(
  headers: Record<string, string>,
  inheritedHeaders: Record<string, string> = {}
): string[] {
  return Object.entries(headers)
    .filter(
      ([header, value]) =>
        !inheritedHeaders[header] ||
        inheritedHeaders[header] !== value ||
        value.includes(':splat')
    )
    .map(([header, value]) => {
      const values = [`  ${header}: ${value}`];
      if (inheritedHeaders[header]) {
        values.unshift(`  ! ${header}`);
      }
      return values;
    })
    .reduce((prev, cur) => {
      prev.push(...cur);
      return prev
    }, []);
}

function inheritedPathMatches(inheritedPath: string, path: string, checkLength: boolean = false) {
  const inheritedPathParts = (inheritedPath == '/') ? [] : inheritedPath.split('/');
  const pathParts = path.split('/');
  for (let i = 0; i < pathParts.length; i++) {
    if (inheritedPathParts[i] == undefined) return true;
    if (inheritedPathParts[i].startsWith(':')) continue;
    if (inheritedPathParts[i] != pathParts[i]) return false;
  }
  return checkLength && inheritedPathParts.length == pathParts.length;
}
/**
 * Recursively process a tree of header rules into an array of _headers file output lines.
 */
function processHeaderTree(
  tree: CloudflareHeaderTreeNode,
  baseURL: string,
  inheritableHeaders: Record<string, Record<string, string>> = {}
): string[] {
  const contents: string[] = [];

  if (tree.headers) {
    let inheritedHeaders = {};
    for (const [iPath, iHeaders] of Object.entries(inheritableHeaders)) {
      if (inheritedPathMatches(iPath, tree.path, false)) {
        inheritedHeaders = {
          ...inheritedHeaders,
          ...iHeaders
        };
      }
    }
    const headerValues = processHeaderValues(tree.headers, inheritedHeaders);
    if (headerValues.length > 0) {
      contents.push(joinURL(baseURL, tree.path), ...headerValues);
    }
  }

  if (tree.splatHeaders) {
    let inheritedSplatHeaders = {};
    for (const [iPath, iHeaders] of Object.entries(inheritableHeaders)) {
      if (inheritedPathMatches(iPath, tree.path, true)) {
        inheritedSplatHeaders = {
          ...inheritedSplatHeaders,
          ...iHeaders
        };
      }
    }
    inheritableHeaders[tree.path] = {
      ...inheritedSplatHeaders,
      ...tree.splatHeaders,
    };
    const splatHeaderValues = processHeaderValues(tree.splatHeaders, inheritedSplatHeaders);
    if (splatHeaderValues.length > 0) {
      contents.push(joinURL(baseURL, tree.path, "/*"), ...splatHeaderValues);
    }
  }

  for (const [_, child] of Array.from(tree.children.entries()).sort(([aPath], [bPath]) =>
    aPath.localeCompare(bPath)
  )) {
    contents.push(...processHeaderTree(child, baseURL, inheritableHeaders));
  }

  return contents;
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

  const contents = getRouteRulesHeaders(nitro);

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
  const redirectsPath = join(nitro.options.output.dir, "_redirects");
  const staticFallback = existsSync(join(nitro.options.output.publicDir, "404.html"))
    ? `${joinURL(nitro.options.baseURL, "/*")} ${joinURL(nitro.options.baseURL, "/404.html")} 404`
    : "";
  const contents: string[] = [];

  // Most specific first, as the first matching rule wins
  const routes = sortRoutes(Object.keys(nitro.options.routeRules));
  const redirects = routes.filter((key) => nitro.options.routeRules[key].redirect);
  const writtenRedirects = redirects.filter((key) => isWritableRoute(key));
  for (const key of routes) {
    const redirect = nitro.options.routeRules[key].redirect;
    if (redirect === false) {
      // Cloudflare also applies `_redirects` to static files, and a splat rule cannot
      // exclude a path: rewrite an opted out path to itself, so that it matches first.
      // A single-segment `*` is left out, as a `_redirects` splat matches any depth.
      if (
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
    const code = redirect.status;
    const from = joinURL(nitro.options.baseURL, routeToSplat(key));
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
