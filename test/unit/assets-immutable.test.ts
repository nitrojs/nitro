import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Nitro } from "nitro/types";
import { addClientAssetsDir, recordOutputImmutable } from "../../src/build/assets.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("recordOutputImmutable", () => {
  it("records boolean flags and ignores builders without them", () => {
    const nitro = {} as Nitro;
    recordOutputImmutable(nitro, {
      a: { fileName: "assets/app-abc123.js", immutable: true },
      b: { fileName: "assets/fixed.js", immutable: false },
      c: { fileName: "assets/unknown.js" },
    });
    expect(nitro._assetsImmutable).toEqual(
      new Map([
        ["assets/app-abc123.js", true],
        ["assets/fixed.js", false],
      ])
    );
  });

  it("keeps a file non-immutable if any environment reports false", () => {
    const nitro = {} as Nitro;
    recordOutputImmutable(nitro, {
      a: { fileName: "assets/shared.js", immutable: true },
    });
    recordOutputImmutable(nitro, {
      a: { fileName: "assets/shared.js", immutable: false },
    });
    expect(nitro._assetsImmutable!.get("assets/shared.js")).toBe(false);
  });
});

describe("addClientAssetsDir", () => {
  it("warns about files in the dir that are not immutable", async () => {
    const root = await mkdtemp(join(tmpdir(), "nitro-client-assets-"));
    tempDirs.push(root);
    await mkdir(join(root, "_assets"), { recursive: true });
    const warn = vi.fn();
    const nitro = {
      options: {
        output: { publicDir: root },
        routeRules: {},
        publicAssets: [],
      },
      logger: { warn },
      _assetsImmutable: new Map([
        ["_assets/app-abc123.js", true],
        ["_assets/fixed.js", false],
        ["other/fixed.js", false],
      ]),
    } as unknown as Nitro;

    addClientAssetsDir(nitro, "_assets");

    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls[0][0] as string;
    expect(message).toContain("/_assets");
    expect(message).toContain("_assets/fixed.js");
    expect(message).not.toContain("app-abc123.js");
    expect(message).not.toContain("other/fixed.js");
  });

  it("warns about unflagged files on disk in the dir while ignoring compressed copies of immutable assets", async () => {
    const root = await mkdtemp(join(tmpdir(), "nitro-client-assets-"));
    tempDirs.push(root);
    await mkdir(join(root, "_assets/nested"), { recursive: true });
    await writeFile(join(root, "_assets/app-abc123.js"), "ok");
    await writeFile(join(root, "_assets/app-abc123.js.gz"), "ok");
    await writeFile(join(root, "_assets/nested/config.json"), "{}");
    const warn = vi.fn();
    const nitro = {
      options: {
        output: { publicDir: root },
        routeRules: {},
        publicAssets: [],
      },
      logger: { warn },
      _assetsImmutable: new Map([["_assets/app-abc123.js", true]]),
    } as unknown as Nitro;

    addClientAssetsDir(nitro, "_assets");

    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls[0][0] as string;
    expect(message).toContain("_assets/nested/config.json");
    expect(message).not.toContain("app-abc123.js");
  });

  it("ignores compressed copies recorded as non-immutable when their base file is immutable", async () => {
    const root = await mkdtemp(join(tmpdir(), "nitro-client-assets-"));
    tempDirs.push(root);
    await mkdir(join(root, "_assets"), { recursive: true });
    await writeFile(join(root, "_assets/app-abc123.js"), "ok");
    await writeFile(join(root, "_assets/app-abc123.js.gz"), "ok");
    const warn = vi.fn();
    const nitro = {
      options: {
        output: { publicDir: root },
        routeRules: {},
        publicAssets: [],
      },
      logger: { warn },
      _assetsImmutable: new Map([
        ["_assets/app-abc123.js", true],
        ["_assets/app-abc123.js.gz", false],
      ]),
    } as unknown as Nitro;

    addClientAssetsDir(nitro, "_assets");

    expect(warn).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("warns about symlinked files in the dir", async () => {
    const root = await mkdtemp(join(tmpdir(), "nitro-client-assets-"));
    tempDirs.push(root);
    await mkdir(join(root, "_assets"), { recursive: true });
    await writeFile(join(root, "config.json"), "{}");
    await symlink(join(root, "config.json"), join(root, "_assets/config.json"));
    const warn = vi.fn();
    const nitro = {
      options: {
        output: { publicDir: root },
        routeRules: {},
        publicAssets: [],
      },
      logger: { warn },
      _assetsImmutable: new Map([["_assets/app-abc123.js", true]]),
    } as unknown as Nitro;

    addClientAssetsDir(nitro, "_assets");

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("_assets/config.json");
  });

  it("does not warn when immutable flags are unavailable", async () => {
    const root = await mkdtemp(join(tmpdir(), "nitro-client-assets-"));
    tempDirs.push(root);
    await mkdir(join(root, "_assets"), { recursive: true });
    const warn = vi.fn();
    const nitro = {
      options: {
        output: { publicDir: root },
        routeRules: {},
        publicAssets: [],
      },
      logger: { warn },
    } as unknown as Nitro;

    addClientAssetsDir(nitro, "_assets");

    expect(warn).not.toHaveBeenCalled();
  });
});
