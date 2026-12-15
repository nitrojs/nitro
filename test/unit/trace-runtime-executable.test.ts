import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, describe, expect, it } from "vitest";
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
    rootDir = realpathSync(mkdtempSync(join(tmpdir(), "nitro-runtime-executable-")));
    process.chdir(rootDir);
    const runtimeBin = join(rootDir, "node_modules/node/bin/node");
    writeFiles(rootDir, {
      "node_modules/node/package.json": JSON.stringify({ name: "node", bin: { node: "bin/node" } }),
      "node_modules/node/bin/node": "node",
      "node_modules/native-pkg/package.json": JSON.stringify({
        name: "native-pkg",
        main: "index.js",
      }),
      "node_modules/native-pkg/paths.js": `const SELF_PATH = ${JSON.stringify(runtimeBin)};\nmodule.exports = { SELF_PATH };\n`,
      "node_modules/native-pkg/index.js": `const fs = require("node:fs");\nconst { SELF_PATH } = require("./paths.js");\nmodule.exports = fs.readFileSync(SELF_PATH);\n`,
    });
    Object.defineProperty(process, "execPath", { value: runtimeBin, configurable: true });

    let tracedFiles: string[] = [];
    const plugin = externals({
      rootDir,
      conditions: ["node"],
      exclude: [],
      include: ["native-pkg"],
      trace: {
        outDir: join(rootDir, ".output/server"),
        nft,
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

    expect(tracedFiles.some((file) => file.includes("native-pkg"))).toBe(true);
    expect(tracedFiles.some((file) => file.includes("node_modules/node/"))).toBe(false);
  });
});

function writeFiles(dir: string, files: Record<string, string>) {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
}
