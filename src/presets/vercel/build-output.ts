import fsp from "node:fs/promises";
import type { Nitro } from "nitro/types";
import { dirname, resolve } from "pathe";
import { writeFile } from "../_utils/fs.ts";
import type { VercelServerlessFunctionConfig } from "./types.ts";
import { generateBuildConfig } from "./build-config.ts";
import { createFileExcluder } from "./exclude-files.ts";
import {
  ISR_SUFFIX,
  createFunctionDirWithCustomConfig,
  createPatternRouter,
  createTriggeredRouteMatcher,
  getFunctionRules,
  getObservabilityRoutes,
  linkFunctionDir,
  matchPattern,
  normalizeRouteDest,
  writePrerenderConfig,
} from "./functions.ts";
import { getVercelScheduleFunction } from "./schedules.ts";
import { assertTriggerGuard } from "./triggers.ts";

export async function generateFunctionFiles(nitro: Nitro) {
  const o11Routes = getObservabilityRoutes(nitro);

  const buildConfigPath = resolve(nitro.options.output.dir, "config.json");
  const buildConfig = generateBuildConfig(nitro, o11Routes);
  await writeFile(buildConfigPath, JSON.stringify(buildConfig, null, 2));

  const baseFunctionConfig: VercelServerlessFunctionConfig = {
    handler: "index.mjs",
    launcherType: "Nodejs",
    shouldAddHelpers: false,
    supportsResponseStreaming: true,
    ...(nitro.options.sourcemap ? { shouldAddSourcemapSupport: true } : {}),
    ...nitro.options.vercel?.functions,
  };

  if (
    Array.isArray(baseFunctionConfig.experimentalTriggers) &&
    baseFunctionConfig.experimentalTriggers.length > 0
  ) {
    nitro.logger.warn(
      "`experimentalTriggers` on the base `vercel.functions` config applies to the catch-all function and is likely not what you want. " +
        "Routes with queue triggers are not accessible on the web. " +
        "Use `vercel.functionRules` to attach triggers to specific routes instead."
    );
  }

  const { excludeFiles: baseExcludeFiles, ...baseVcConfig } = baseFunctionConfig;
  const functionConfigPath = resolve(nitro.options.output.serverDir, ".vc-config.json");
  await writeFile(functionConfigPath, JSON.stringify(baseVcConfig, null, 2));

  const serverDir = nitro.options.output.serverDir;
  const excluder = createFileExcluder();

  const scheduleFunction = getVercelScheduleFunction(nitro);
  const functionRules = getFunctionRules(nitro);
  assertTriggerGuard(nitro);
  const hasRouteFunctionConfig = functionRules && Object.keys(functionRules).length > 0;
  const routeFuncRouter = hasRouteFunctionConfig ? createPatternRouter(functionRules) : undefined;
  const isTriggered = createTriggeredRouteMatcher(nitro);

  // Write ISR functions
  const isrFuncDirs = new Set<string>();
  for (const [key, value] of Object.entries(nitro.options.routeRules)) {
    if (!value.isr) {
      continue;
    }
    if (isTriggered(key)) {
      nitro.logger.warn(
        `[vercel] \`isr\` is ignored for \`${key}\`: the route has triggers in \`vercel.functionRules\`.`
      );
      continue;
    }

    const funcPrefix = resolve(serverDir, "..", normalizeRouteDest(key) + ISR_SUFFIX);

    const matchData = routeFuncRouter && matchPattern(routeFuncRouter, key).at(-1);
    if (matchData) {
      isrFuncDirs.add(resolve(serverDir, "..", normalizeRouteDest(key) + ".func"));
      await createFunctionDirWithCustomConfig(
        funcPrefix + ".func",
        serverDir,
        baseFunctionConfig,
        matchData,
        normalizeRouteDest(key) + ISR_SUFFIX,
        excluder
      );
    } else {
      await linkFunctionDir(funcPrefix + ".func", serverDir);
    }

    await writePrerenderConfig(
      funcPrefix + ".prerender-config.json",
      value.isr,
      nitro.options.vercel?.config?.bypassToken
    );
  }

  // Write functionRules custom function directories
  const createdFuncDirs = new Set<string>();
  if (hasRouteFunctionConfig) {
    for (const [pattern, overrides] of Object.entries(functionRules!)) {
      const funcDir = resolve(serverDir, "..", normalizeRouteDest(pattern) + ".func");
      // Skip if ISR already created a custom config function for this route
      if (isrFuncDirs.has(funcDir)) {
        continue;
      }
      await createFunctionDirWithCustomConfig(
        funcDir,
        serverDir,
        baseFunctionConfig,
        overrides,
        normalizeRouteDest(pattern),
        excluder
      );
      createdFuncDirs.add(funcDir);
    }
  }

  // Write the private scheduled tasks function, without a route
  if (scheduleFunction) {
    const funcDir = resolve(serverDir, "..", scheduleFunction.functionPath + ".func");
    await fsp.mkdir(dirname(funcDir), { recursive: true });
    await createFunctionDirWithCustomConfig(
      funcDir,
      serverDir,
      baseFunctionConfig,
      scheduleFunction.overrides,
      scheduleFunction.functionPath,
      excluder
    );
  }

  // Write observability routes
  for (const route of o11Routes) {
    const funcDir = resolve(serverDir, "..", route.dest) + ".func";

    // Skip if already created by functionRules
    if (createdFuncDirs.has(funcDir)) {
      continue;
    }

    const matchData = routeFuncRouter && matchPattern(routeFuncRouter, route.route).at(-1);
    if (matchData) {
      await createFunctionDirWithCustomConfig(
        funcDir,
        serverDir,
        baseFunctionConfig,
        matchData,
        route.dest,
        excluder
      );
    } else {
      await linkFunctionDir(funcDir, serverDir);
    }
  }

  // Exclude files from the base function last, once every custom function is copied from it
  await excluder.exclude(serverDir, baseExcludeFiles, {
    handler: baseVcConfig.handler as string | undefined,
  });
  for (const pattern of excluder.unmatchedPatterns()) {
    nitro.logger.warn(
      `[vercel] \`excludeFiles\` pattern \`${pattern}\` did not match any file in the function output.`
    );
  }
}

export async function generateStaticFiles(nitro: Nitro) {
  const buildConfigPath = resolve(nitro.options.output.dir, "config.json");
  const buildConfig = generateBuildConfig(nitro);
  await writeFile(buildConfigPath, JSON.stringify(buildConfig, null, 2));
}
