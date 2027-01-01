import type { Nitro, NitroBuildInfo, WorkerAddress } from "nitro/types";
import { resolveModulePath } from "exsolve";
import { join, relative, resolve } from "pathe";
import { version as nitroVersion } from "#nitro/meta";
import { presetsWithConfig } from "../presets/_types.gen.ts";
import { writeFile } from "../utils/fs.ts";
import { getSourceDateEpoch } from "../utils/source-date-epoch.ts";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { RolldownOutput } from "rolldown";
import type { RollupOutput } from "rollup";
import { BUILD_EXTENSIONS } from "./_extensions.ts";

const NITRO_WELLKNOWN_DIR = "node_modules/.nitro";

export interface GetBuildInfoOptions {
  /** Project root directory used to locate the last build output. */
  rootDir?: string;
  /** Explicit build output directory, resolved relative to `rootDir` (skips the last build lookup). */
  outputDir?: string;
}

export async function getBuildInfo(
  opts: GetBuildInfoOptions
): Promise<
  | { outputDir?: undefined; buildInfo?: undefined }
  | { outputDir: string; buildInfo?: NitroBuildInfo }
> {
  const rootDir = resolve(opts.rootDir || ".");
  const outputDir = opts.outputDir
    ? resolve(rootDir, opts.outputDir)
    : await findLastBuildDir(rootDir);

  const isDir = await stat(outputDir)
    .then((s) => s.isDirectory())
    .catch(() => false);
  if (!isDir) {
    return {};
  }

  const buildInfo = (await readFile(resolve(outputDir, "nitro.json"), "utf8")
    .then(JSON.parse)
    .catch(() => undefined)) as NitroBuildInfo | undefined;

  return {
    outputDir,
    buildInfo,
  };
}

export async function findLastBuildDir(root: string): Promise<string> {
  const lastBuildLink = join(root, NITRO_WELLKNOWN_DIR, "last-build.json");
  const outputDir = await readFile(lastBuildLink, "utf8")
    .then(JSON.parse)
    .then((data) => resolve(lastBuildLink, data.outputDir || "../../../.output"))
    .catch(() => resolve(root, ".output"));
  return outputDir;
}

export async function writeBuildInfo(
  nitro: Nitro,
  output: RolldownOutput | RollupOutput | undefined
): Promise<NitroBuildInfo> {
  const serverEntryName = resolveNitroServerEntry(nitro, output);

  const buildInfoPath = resolve(nitro.options.output.dir, "nitro.json");
  const buildInfo: NitroBuildInfo = {
    date: (getSourceDateEpoch() || new Date()).toJSON(),
    sourceDateEpoch: process.env.SOURCE_DATE_EPOCH !== undefined || undefined,
    preset: nitro.options.preset,
    envName: nitro.options.envName,
    framework: nitro.options.framework,
    versions: {
      nitro: nitroVersion,
    },
    serverEntry: serverEntryName
      ? relative(nitro.options.output.dir, join(nitro.options.output.serverDir, serverEntryName))
      : undefined,
    publicDir: relative(
      nitro.options.output.dir,
      resolve(nitro.options.output.dir, nitro.options.output.publicDir)
    ),
    commands: {
      preview: nitro.options.commands.preview,
      deploy:
        typeof nitro.options.commands.deploy === "string"
          ? nitro.options.commands.deploy
          : undefined,
    },
    config: {
      ...Object.fromEntries(presetsWithConfig.map((key) => [key, nitro.options[key]])),
    },
  };

  await writeFile(buildInfoPath, JSON.stringify(buildInfo, null, 2), nitro.logger);

  const lastBuild = join(nitro.options.rootDir, NITRO_WELLKNOWN_DIR, "last-build.json");
  await mkdir(dirname(lastBuild), { recursive: true });
  await writeFile(
    lastBuild,
    JSON.stringify({
      outputDir: relative(lastBuild, nitro.options.output.dir),
    })
  );
  return buildInfo;
}

export async function writeDevBuildInfo(
  nitro: Nitro,
  dev: { workerAddress?: WorkerAddress; url?: string; tasksURL?: string }
): Promise<void> {
  const buildInfoPath = join(nitro.options.rootDir, NITRO_WELLKNOWN_DIR, "nitro.dev.json");
  const buildInfo: NitroBuildInfo = {
    date: new Date().toJSON(),
    preset: nitro.options.preset,
    envName: nitro.options.envName,
    framework: nitro.options.framework,
    versions: {
      nitro: nitroVersion,
    },
    dev: {
      pid: process.pid,
      baseURL: nitro.options.baseURL,
      ...dev,
    },
  };
  // Atomically, so that CLI commands (`nitro fetch`) never read a partial file
  const tmpPath = `${buildInfoPath}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(buildInfo, null, 2));
    await rename(tmpPath, buildInfoPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

/** Build info of the dev server of the project, if its process is still running. */
export async function getDevBuildInfo(rootDir: string): Promise<NitroBuildInfo | undefined> {
  const buildInfo = (await readFile(join(rootDir, NITRO_WELLKNOWN_DIR, "nitro.dev.json"), "utf8")
    .then(JSON.parse)
    .catch(() => undefined)) as NitroBuildInfo | undefined;
  if (!buildInfo?.dev?.pid) {
    return;
  }
  try {
    process.kill(buildInfo.dev.pid, 0);
  } catch {
    return;
  }
  return buildInfo;
}

function resolveNitroServerEntry(
  nitro: Nitro,
  output: RolldownOutput | RollupOutput | undefined
): string | undefined {
  const entries = output?.output.filter((item) => item.type === "chunk" && item.isEntry) ?? [];
  if (entries.length < 2) {
    return entries[0]?.fileName;
  }
  const nitroEntry = resolve(
    (!nitro.options.entry.startsWith("#") &&
      resolveModulePath(nitro.options.entry, { try: true, extensions: BUILD_EXTENSIONS })) ||
      nitro.options.entry
  );
  const match = entries.find(
    (item) =>
      item.type === "chunk" && !!item.facadeModuleId && resolve(item.facadeModuleId) === nitroEntry
  );
  if (!match) {
    nitro.logger.warn(
      `Could not find the output chunk for Nitro entry \`${nitro.options.entry}\`. Using \`${entries[0].fileName}\` as server entry.`
    );
  }
  return (match || entries[0]).fileName;
}
