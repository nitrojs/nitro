import type { NitroBuildInfo } from "nitro/types";
import type { ServerHandler, ServerRequest } from "srvx";
import type { LoadOptions } from "srvx/loader";
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import consola from "consola";
import { resolveModulePath } from "exsolve";
import { basename, dirname, join, resolve } from "pathe";
import { proxyFetch, proxyUpgrade, type ProxyUpgradeOptions } from "httpxy";
import { prettyPath } from "./utils/fs.ts";
import { getBuildInfo } from "./build/info.ts";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

export interface PreviewInstance {
  fetch: ServerHandler;
  upgrade?: (
    req: IncomingMessage,
    socket: Duplex,
    head?: Buffer,
    opts?: ProxyUpgradeOptions
  ) => Promise<void>;
  close: () => Promise<void>;
  /** Port the built server would listen on (from its environment variables or server entry). */
  port?: number | string;
}

export interface PreviewOptions {
  /** Project root directory (used to locate the build output and load `.env` files). */
  rootDir: string;
  /** Explicit build output directory, resolved relative to `rootDir` (defaults to the last build output). */
  outputDir?: string;
  loader?: LoadOptions;
  /** Print the summary of the build (enabled by default). */
  printBuildInfo?: boolean;
}

export async function startPreview(opts: PreviewOptions): Promise<PreviewInstance> {
  const { outputDir, buildInfo } = await getBuildInfo({
    rootDir: opts.rootDir,
    outputDir: opts.outputDir,
  });

  if (!buildInfo) {
    throw new Error(
      "Cannot load nitro build info. Make sure to build first, or use `nitro start` to run the sources without a build."
    );
  }

  if (opts.printBuildInfo !== false) {
    printBuildInfo(outputDir, buildInfo);
  }

  if (buildInfo.date && !buildInfo.sourceDateEpoch) {
    await warnOutdatedBuild(opts.rootDir, buildInfo.date);
  }

  // Load .env files for preview mode
  const dotEnvEntries = await loadPreviewDotEnv(opts.rootDir);
  if (dotEnvEntries.length > 0) {
    consola.box({
      title: " [Environment Variables] ",
      message: [
        "Loaded variables from .env files (preview mode only).",
        "Set platform environment variables for production:",
        ...dotEnvEntries.map(([key, val]) => ` - ${key}`),
      ].join("\n"),
    });
  }

  // Currently cloudflare preset strictly requires preview command
  if (buildInfo.preset.includes("cloudflare")) {
    if (!buildInfo.commands?.preview) {
      throw new Error(`No nitro build preview command found for the "${buildInfo.preset}" preset.`);
    }
    return await runPreviewCommand({
      command: buildInfo.commands.preview,
      cwd: opts.rootDir,
      env: dotEnvEntries,
    });
  }

  // Bun preset builds may resolve Bun-only code (`bun` export condition)
  if (buildInfo.preset === "bun" && !process.versions.bun && buildInfo.commands?.preview) {
    return await runPreviewCommand({
      command: buildInfo.commands.preview,
      cwd: outputDir,
      env: dotEnvEntries,
    });
  }

  let port: PreviewInstance["port"];
  let fetchHandler: ServerHandler = () =>
    Promise.resolve(new Response("Not Found", { status: 404 }));

  if (buildInfo.serverEntry) {
    setUnsetEnv(dotEnvEntries);
    const { loadServerEntry } = await import("srvx/loader");
    const entryPath = resolve(outputDir, buildInfo.serverEntry);
    const entry = await loadServerEntry({ entry: entryPath, ...opts.loader });
    port = entry.srvxServer?.options.port;
    if (entry.fetch) {
      fetchHandler = entry.fetch;
    }
  }

  if (buildInfo.publicDir) {
    const { staticMiddleware } = await import("srvx/static");
    const staticHandler = staticMiddleware({ dir: join(outputDir, buildInfo.publicDir) });
    const originalFetchHandler = fetchHandler;
    fetchHandler = async (req) => {
      const staticRes: Response | undefined = await staticHandler(req, () => undefined as any);
      if (staticRes) {
        return staticRes;
      }
      return originalFetchHandler(req);
    };
  }

  return {
    fetch: fetchHandler,
    port,
    async close() {
      // No-op for in-process preview for now
    },
  };
}

/** Load preview `.env` files and apply the variables that are not already set in `process.env`. */
export async function applyPreviewDotEnv(root: string): Promise<[string, string][]> {
  const entries = await loadPreviewDotEnv(root);
  setUnsetEnv(entries);
  return entries;
}

async function loadPreviewDotEnv(root: string): Promise<[string, string][]> {
  const { loadDotenv } = await import("c12");
  const env = await loadDotenv({
    cwd: root,
    fileName: [".env.preview", ".env.production", ".env"],
  });
  return Object.entries(env).filter(([_key, val]) => val) as [string, string][];
}

async function runPreviewCommand(opts: {
  command: string;
  cwd: string;
  env: [string, string][];
}): Promise<PreviewInstance> {
  let [arg0, ...args] = opts.command.split(" ");

  // `npx` runs the bin through `sh -c`, and `dash` does not forward signals to it (#4982)
  if (arg0 === "npx" && args[0] === "wrangler" && !process.versions.bun && !process.versions.deno) {
    const wranglerBin = await resolveWranglerBin(opts.cwd);
    if (wranglerBin) {
      [arg0, ...args] = [process.execPath, wranglerBin, ...args.slice(1)];
    }
  }

  consola.info(`Spawning preview server...`);
  consola.info(opts.command);
  console.log("");

  const { getRandomPort, waitForPort } = await import("get-port-please");
  const randomPort = await getRandomPort();
  const child = spawn(arg0, [...args, "--port", String(randomPort), "--host", "localhost"], {
    stdio: "inherit",
    cwd: opts.cwd,
    env: {
      ...process.env,
      ...Object.fromEntries(opts.env ?? []),
      PORT: String(randomPort),
    },
  });

  const isRunning = () => !!child.pid && child.exitCode === null && child.signalCode === null;
  const killChild = (signal: NodeJS.Signals) => {
    if (isRunning()) {
      child.kill(signal);
    }
  };

  const signals = ["SIGINT", "SIGHUP"] as const;
  for (const sig of signals) {
    process.once(sig, killChild);
  }

  const exited = new Promise<void>((resolve) => {
    child.once("exit", (code) => {
      for (const sig of signals) {
        process.off(sig, killChild);
      }
      if (code && code !== 0) {
        consola.error(`[nitro] Preview server exited with code ${code}`);
      }
      resolve();
    });
  });

  await waitForPort(randomPort, { retries: 20, delay: 500, host: "localhost" });

  return {
    fetch(req: ServerRequest) {
      return proxyFetch({ port: randomPort, host: "localhost" }, req);
    },
    async upgrade(req, socket, head, opts) {
      await proxyUpgrade({ port: randomPort, host: "localhost" }, req, socket, head, opts);
    },
    async close() {
      if (!isRunning()) {
        return;
      }
      child.kill("SIGTERM");
      const forceKill = setTimeout(() => killChild("SIGKILL"), 5000);
      await exited;
      clearTimeout(forceKill);
    },
  };
}

/** Warn when the Nitro config changed after the build (e.g. switched to `builder: false`). */
async function warnOutdatedBuild(rootDir: string, buildDate: string) {
  const buildTime = new Date(buildDate).getTime();
  for (const ext of [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]) {
    const configPath = join(rootDir, `nitro.config${ext}`);
    const mtime = await stat(configPath).then(
      (s) => s.mtimeMs,
      () => undefined
    );
    if (mtime !== undefined && mtime > buildTime) {
      consola.warn(
        `\`${basename(configPath)}\` changed after this build. Run \`nitro build\` again, or \`nitro start\` to run the sources without a build.`
      );
      return;
    }
  }
}

async function resolveWranglerBin(rootDir: string): Promise<string | undefined> {
  const pkgPath = resolveModulePath("wrangler/package.json", { from: `${rootDir}/`, try: true });
  if (!pkgPath) {
    return;
  }
  const pkg = await readFile(pkgPath, "utf8")
    .then(JSON.parse)
    .catch(() => undefined);
  const bin = typeof pkg?.bin === "string" ? pkg.bin : pkg?.bin?.wrangler;
  return bin ? resolve(dirname(pkgPath), bin) : undefined;
}

function setUnsetEnv(entries: [string, string][]) {
  for (const [key, val] of entries) {
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

function printBuildInfo(outputDir: string, buildInfo: NitroBuildInfo) {
  const info = [
    ["Build Directory:", prettyPath(outputDir)],
    ["Date:", buildInfo.date && new Date(buildInfo.date).toLocaleString()],
    ["Nitro Version:", buildInfo.versions.nitro],
    ["Nitro Preset:", buildInfo.preset],
    buildInfo.framework?.name !== "nitro" && [
      "Framework:",
      buildInfo.framework?.name +
        (buildInfo.framework?.version ? ` (v${buildInfo.framework.version})` : ""),
    ],
  ].filter((i) => i && i[1]) as [string, string][];
  consola.box({
    title: " [Build Info] ",
    message: info.map((i) => `- ${i[0]} ${i[1]}`).join("\n"),
  });
}
