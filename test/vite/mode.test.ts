import { fileURLToPath } from "node:url";
import { parseArgs } from "citty";
import type { ArgsDef } from "citty";
import type { Nitro } from "nitro/types";
import { afterEach, describe, expect, test } from "vitest";
import { buildArgs } from "../../src/cli/commands/build.ts";
import devCommand from "../../src/cli/commands/dev.ts";
import serveCommand from "../../src/cli/commands/serve.ts";
import { nitro } from "../../src/vite.ts";

const { resolveConfig } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

const rootDir = fileURLToPath(new URL("./app-fixture", import.meta.url));

describe("vite: mode", () => {
  let instance: Nitro | undefined;

  afterEach(async () => {
    await instance?.close();
    instance = undefined;
  });

  test("records the Vite mode", async () => {
    await resolveConfig(
      {
        root: rootDir,
        configFile: false,
        mode: "staging",
        plugins: [
          nitro({ serverDir: "./" }),
          { name: "capture-nitro", nitro: { setup: (n) => void (instance = n) } },
        ],
      },
      "build"
    );
    expect(instance!.options._vite?.mode).toBe("staging");
  });
});

describe("cli: --mode", () => {
  test.each([
    ["build", buildArgs],
    ["dev", devCommand.args],
    ["serve", serveCommand.args],
  ])("is an alias of --envName for `nitro %s`", (_name, args) => {
    expect(parseArgs(["--mode", "staging"], args as ArgsDef).envName).toBe("staging");
  });
});
