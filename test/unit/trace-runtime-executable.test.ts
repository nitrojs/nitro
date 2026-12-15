import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, describe, expect, it } from "vitest";
import type { ExternalsTraceOptions } from "nf3";
import { externals } from "../../src/build/plugins/externals.ts";

describe("externals tracing (runtime executable)", () => {
  const execPath = process.execPath;
  const cwd = process.cwd();
  let rootDir: string;

  afterEach(() => {
    Object.defineProperty(process, "execPath", { value: execPath, configurable: true });
    process.chdir(cwd);
    rmSync(rootDir, { recursive: true, force: true });
  });

  it.each([
    ["no nft.ignore", undefined],
    ["an nft.ignore function", { ignore: (): boolean => false }],
    ["an nft.ignore function and an empty base", { ignore: (): boolean => false, base: "" }],
  ])("does not trace the package holding the build's executable with %s", async (_, nft) => {
    const tracedFiles = await trace(
      "node_modules/node/bin/node",
      "node_modules/node/bin/node",
      nft
    );
    expect(tracedFiles.some((file) => file.includes("native-pkg"))).toBe(true);
    expect(tracedFiles.some((file) => file.includes("node_modules/node/"))).toBe(false);
  });

  it("matches the executable as a literal path, not a glob", async () => {
    const tracedFiles = await trace(
      "node_modules/[o]ther-pkg/asset.bin",
      "node_modules/other-pkg/asset.bin"
    );
    expect(tracedFiles.some((file) => file.endsWith("other-pkg/asset.bin"))).toBe(true);
  });

  it("keeps applying an nft.ignore glob", async () => {
    const tracedFiles = await trace(
      "node_modules/node/bin/node",
      "node_modules/other-pkg/asset.bin",
      (root) => ({ ignore: [join(root, "node_modules/other-pkg/**")] })
    );
    expect(tracedFiles.some((file) => file.includes("other-pkg"))).toBe(false);
  });

  async function trace(
    executable: string,
    readFile: string,
    nft?: ExternalsTraceOptions["nft"] | ((root: string) => ExternalsTraceOptions["nft"])
  ): Promise<string[]> {
    rootDir = realpathSync(mkdtempSync(join(tmpdir(), "nitro-runtime-executable-")));
    process.chdir(rootDir);
    const readPath = join(rootDir, readFile);
    writeFiles(rootDir, {
      "node_modules/node/package.json": JSON.stringify({ name: "node", bin: { node: "bin/node" } }),
      "node_modules/node/bin/node": "node",
      "node_modules/native-pkg/package.json": JSON.stringify({
        name: "native-pkg",
        main: "index.js",
      }),
      "node_modules/other-pkg/package.json": JSON.stringify({ name: "other-pkg" }),
      "node_modules/other-pkg/asset.bin": "asset",
      "node_modules/native-pkg/paths.js": `const SELF_PATH = ${JSON.stringify(readPath)};\nmodule.exports = { SELF_PATH };\n`,
      "node_modules/native-pkg/index.js": `const fs = require("node:fs");\nconst { SELF_PATH } = require("./paths.js");\nmodule.exports = fs.readFileSync(SELF_PATH);\n`,
    });
    Object.defineProperty(process, "execPath", {
      value: join(rootDir, executable),
      configurable: true,
    });

    let tracedFiles: string[] = [];
    const plugin = externals({
      rootDir,
      conditions: ["node"],
      exclude: [],
      include: ["native-pkg"],
      trace: {
        outDir: join(rootDir, ".output/server"),
        nft: typeof nft === "function" ? nft(rootDir) : nft,
        hooks: {
          tracedFiles: (files) => {
            tracedFiles = Object.keys(files);
          },
        },
      },
    });
    const handler = (plugin.resolveId as any).handler.bind({ resolve: async () => null });
    await handler("native-pkg", join(rootDir, ".nitro/index.js"), {});
    await (plugin.buildEnd as any).handler.call({});
    return tracedFiles;
  }
});

function writeFiles(dir: string, files: Record<string, string>) {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
}
