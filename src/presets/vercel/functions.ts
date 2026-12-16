import fsp from "node:fs/promises";
import { constants } from "node:fs";
import { defu } from "defu";
import type { Nitro } from "nitro/types";
import { basename, dirname, relative, resolve } from "pathe";
import { writeFile } from "../_utils/fs.ts";
import type { VercelServerlessFunctionConfig } from "./types.ts";
import type { FileExcluder } from "./exclude-files.ts";
import { SCHEDULE_HANDLER_ROUTE, getVercelScheduleFunction } from "./schedules.ts";

/**
 * `vercel.functionRules`, without the rule for the private scheduled tasks function, which is
 * written separately and must not get a public route.
 */
export function getFunctionRules(nitro: Nitro) {
  const functionRules = nitro.options.vercel?.functionRules;
  if (!functionRules || !getVercelScheduleFunction(nitro)) {
    return functionRules;
  }
  const { [SCHEDULE_HANDLER_ROUTE]: _scheduleRule, ...rest } = functionRules;
  return rest;
}

export async function createFunctionDirWithCustomConfig(
  funcDir: string,
  serverDir: string,
  baseFunctionConfig: VercelServerlessFunctionConfig,
  overrides: VercelServerlessFunctionConfig,
  functionPath: string,
  excluder: FileExcluder
) {
  await fsp.cp(serverDir, funcDir, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
    filter: (src) => basename(src) !== ".vc-config.json",
  });
  const mergedConfig = defu(overrides, baseFunctionConfig);
  for (const [key, value] of Object.entries(overrides)) {
    if (Array.isArray(value)) {
      (mergedConfig as Record<string, unknown>)[key] = value;
    }
  }

  // Auto-derive consumer for queue/v2beta triggers
  const triggers = mergedConfig.experimentalTriggers;
  if (Array.isArray(triggers)) {
    for (const trigger of triggers as Array<Record<string, unknown>>) {
      if (trigger.type === "queue/v2beta" && !trigger.consumer) {
        trigger.consumer = sanitizeConsumerName(functionPath);
      }
    }
  }

  const { excludeFiles, ...vcConfig } = mergedConfig;
  await excluder.exclude(funcDir, excludeFiles, {
    handler: vcConfig.handler as string | undefined,
  });

  await writeFile(resolve(funcDir, ".vc-config.json"), JSON.stringify(vcConfig, null, 2));
}

/** A function directory that shares the base function through a symlink. */
export async function linkFunctionDir(funcDir: string, serverDir: string) {
  await fsp.mkdir(dirname(funcDir), { recursive: true });
  await fsp.symlink("./" + relative(dirname(funcDir), serverDir), funcDir, "junction");
}

/**
 * Encodes a function path into a consumer name for queue/v2beta triggers.
 * Mirrors the encoding from @vercel/build-utils sanitizeConsumerName().
 * @see https://github.com/vercel/vercel/blob/main/packages/build-utils/src/lambda.ts
 */
export function sanitizeConsumerName(functionPath: string): string {
  let result = "";
  for (const char of functionPath) {
    if (char === "_") {
      result += "__";
    } else if (char === "/") {
      result += "_S";
    } else if (char === ".") {
      result += "_D";
    } else if (/[A-Za-z0-9-]/.test(char)) {
      result += char;
    } else {
      result += "_" + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return result;
}
