import { mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import consola from "consola";
import type { Nitro } from "nitro/types";
import { writeBuildInfo } from "../../src/build/info.ts";
import { startPreview } from "../../src/preview.ts";

describe("preview reproducible build timestamps", () => {
  let rootDir: string;

  beforeEach(async () => {
    vi.stubEnv("SOURCE_DATE_EPOCH", undefined);
    rootDir = await realpath(await mkdtemp(join(tmpdir(), "nitro-preview-epoch-")));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    await rm(rootDir, { recursive: true, force: true });
  });

  async function writeFixture(value: string | undefined, date: string) {
    vi.stubEnv("SOURCE_DATE_EPOCH", value);
    vi.useFakeTimers();
    vi.setSystemTime(date);
    await writeFile(join(rootDir, "nitro.config.ts"), "export default {}", "utf8");
    const nitro = {
      logger: { info: vi.fn(), warn: vi.fn() },
      options: {
        rootDir,
        output: {
          dir: join(rootDir, ".output"),
          serverDir: join(rootDir, ".output/server"),
          publicDir: join(rootDir, ".output/public"),
        },
        commands: {},
        preset: "node-server",
        framework: { name: "nitro", version: "3" },
      },
    } as unknown as Nitro;
    await writeBuildInfo(nitro, undefined);
    const info = JSON.parse(await readFile(join(rootDir, ".output/nitro.json"), "utf8"));
    vi.unstubAllEnvs();
    vi.useRealTimers();
    return info;
  }

  it("does not treat a pinned date as the wall-clock start time", async () => {
    vi.spyOn(consola, "warn").mockImplementation(() => {});
    const info = await writeFixture("1970-01-01T00:00:00Z", "2024-03-01T00:00:00Z");
    expect(info.sourceDateEpoch).toBe(true);
    await startPreview({ rootDir, printBuildInfo: false });
    expect(consola.warn).not.toHaveBeenCalled();
  });

  it("warns about a normal outdated config file", async () => {
    const warn = vi.spyOn(consola, "warn").mockImplementation(() => {});
    await writeFixture(undefined, "2024-01-03T00:00:00Z");
    await utimes(join(rootDir, "nitro.config.ts"), new Date("2024-01-04"), new Date("2024-01-04"));
    await startPreview({ rootDir, printBuildInfo: false });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("changed after this build"));
  });
});
