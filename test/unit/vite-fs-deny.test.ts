import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Nitro, NitroOptions } from "nitro/types";
import { join } from "pathe";
import picomatch from "picomatch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadOptions } from "../../src/config/loader.ts";
import allPresets from "../../src/presets/_all.gen.ts";
import { MERGED_WRANGLER_CONFIG_FILE } from "../../src/utils/wrangler.ts";
import { resolveNitroFsDeny, viteDefaultFsDeny } from "../../src/build/vite/_fs-deny.ts";

const { resolveConfig } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");

// Production presets with a server output (`base-worker` is an abstract base)
const presetNames = [
  ...new Set(
    allPresets
      .filter(({ _meta }) => !_meta.dev && !_meta.static && _meta.name !== "base-worker")
      .map(({ _meta }) => _meta.name)
  ),
];

describe("vite: server.fs.deny of Nitro", () => {
  let rootDir: string;
  let devOptions: NitroOptions;

  beforeAll(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "nitro-fs-deny-"));
    devOptions = await loadOptions({ rootDir, dev: true, builder: "vite" });
  });

  afterAll(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  const isDenied = (deny: string[], path: string) =>
    picomatch(
      deny.map((pattern) => (pattern.includes("/") ? pattern : `**/${pattern}`)),
      { matchBase: false, nocase: true, dot: true }
    )(path);

  it("keeps the defaults of Vite", async () => {
    const config = await resolveConfig(
      { root: rootDir, configFile: false, logLevel: "silent" },
      "serve"
    );
    const deny = resolveNitroFsDeny({ options: devOptions } as Nitro);
    // A path for each pattern of the installed Vite (older versions have fewer, narrower ones)
    for (const pattern of config.server.fs.deny) {
      for (const sample of expandBraces(pattern.replace(/^\*\*\//, ""))) {
        const path = join(rootDir, sample.replace(/\*\*/g, "x/y").replace(/\*/g, "x"));
        expect(isDenied(viteDefaultFsDeny, path), `${pattern}: ${path}`).toBe(true);
        expect(isDenied(deny, path), `${pattern}: ${path}`).toBe(true);
      }
    }
  });

  it("denies the output of other apps of the workspace", () => {
    const deny = resolveNitroFsDeny({ options: devOptions } as Nitro);
    for (const path of [
      "../other/.output/server/index.mjs",
      "../other/.vercel/output/functions/__server.func/index.mjs",
      "../other/dist/_worker.js/index.js",
      "../other/node_modules/.nitro/dev/index.mjs",
      "../other/node_modules/.nitro/vite/services/ssr/index.js",
      "../other/node_modules/.nitro/dev-access/session-abc.json",
      "node_modules/.nitro/dev-access/session-abc.json",
    ]) {
      expect(isDenied(deny, join(rootDir, path)), path).toBe(true);
    }
    expect(isDenied(deny, join(rootDir, "../other/server.ts"))).toBe(false);
    expect(isDenied(deny, join(rootDir, "../other/node_modules/.nitro/types/nitro.d.ts"))).toBe(
      false
    );
  });

  it("denies the merged Wrangler config of dev, also when a deny list is configured", () => {
    for (const userDeny of [undefined, []]) {
      const deny = resolveNitroFsDeny({ options: devOptions } as Nitro, { userDeny });
      for (const dir of [".", "../other"]) {
        expect(isDenied(deny, join(rootDir, dir, MERGED_WRANGLER_CONFIG_FILE)), dir).toBe(true);
      }
    }
  });

  it("does not deny the project when it is in a directory named like an output", async () => {
    const options = await loadOptions({
      rootDir: join(rootDir, ".output/app"),
      dev: true,
      builder: "vite",
    });
    const deny = resolveNitroFsDeny({ options } as Nitro);
    expect(isDenied(deny, join(rootDir, ".output/app/server.ts"))).toBe(false);
    expect(isDenied(deny, join(rootDir, ".output/app/.output/server/index.mjs"))).toBe(true);
  });

  it("only adds Nitro output when a deny list is configured", () => {
    const deny = resolveNitroFsDeny({ options: devOptions } as Nitro, { userDeny: [] });
    expect(deny).not.toContain(".env");
    expect(isDenied(deny, join(rootDir, ".output/server/index.mjs"))).toBe(true);
  });

  it.each(presetNames)("denies the server output of the `%s` preset", async (preset) => {
    const options = await loadOptions({ rootDir, preset, compatibilityDate: "latest" });
    const deny = resolveNitroFsDeny({ options: devOptions } as Nitro);
    expect(isDenied(deny, join(options.output.serverDir, "index.mjs"))).toBe(true);
  });

  it("never denies the project sources", async () => {
    const options = await loadOptions({
      rootDir,
      dev: true,
      builder: "vite",
      output: { dir: "." },
    });
    const deny = resolveNitroFsDeny({ options } as Nitro);
    expect(isDenied(deny, join(rootDir, "server.ts"))).toBe(false);
    expect(isDenied(deny, join(rootDir, "routes/index.ts"))).toBe(false);
  });

  it("escapes glob characters of paths", () => {
    const deny = resolveNitroFsDeny({
      options: {
        ...devOptions,
        rootDir: "/app/[id]/(x)/",
        output: { ...devOptions.output, dir: "/app/[id]/(x)/out" },
      },
    } as Nitro);
    expect(isDenied(deny, "/app/[id]/(x)/out/server/index.mjs")).toBe(true);
    expect(isDenied(deny, "/app/i/x/out/server/index.mjs")).toBe(false);
    for (const dir of ["/app/a|b", '/app/a"b', "/app/a'b", "/app/a,b", "/app/a$b", "/app/a^b"]) {
      const deny = resolveNitroFsDeny({
        options: { ...devOptions, output: { ...devOptions.output, dir } },
      } as Nitro);
      expect(isDenied(deny, `${dir}/server/index.mjs`), dir).toBe(true);
    }
  });
});

function expandBraces(pattern: string): string[] {
  const match = /\{([^{}]*)\}/.exec(pattern);
  if (!match) {
    return [pattern];
  }
  return match[1]
    .split(",")
    .flatMap((part) =>
      expandBraces(
        pattern.slice(0, match.index) + part + pattern.slice(match.index + match[0].length)
      )
    );
}
