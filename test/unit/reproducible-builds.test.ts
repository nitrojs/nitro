import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import type { Nitro } from "nitro/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeBuildInfo } from "../../src/build/info.ts";

describe("reproducible build timestamps", () => {
  let rootDir: string;

  beforeEach(async () => {
    vi.stubEnv("SOURCE_DATE_EPOCH", undefined);
    rootDir = await realpath(await mkdtemp(join(tmpdir(), "nitro-reproducible-builds-")));
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(rootDir, { recursive: true, force: true });
  });

  function createNitro() {
    return {
      logger: { info: vi.fn(), warn: vi.fn() },
      options: {
        rootDir,
        output: {
          dir: join(rootDir, ".output"),
          serverDir: join(rootDir, ".output/server"),
          publicDir: join(rootDir, ".output/public"),
        },
        commands: {},
      },
    } as unknown as Nitro;
  }

  async function writeNitroJSON() {
    const info = await writeBuildInfo(createNitro(), undefined);
    const saved = JSON.parse(await readFile(join(rootDir, ".output/nitro.json"), "utf8"));
    return { info, saved };
  }

  it.each([
    ["0", "1970-01-01T00:00:00.000Z"],
    ["1700000000.25", "2023-11-14T22:13:20.250Z"],
    ["2024-01-02T03:04:05.678Z", "2024-01-02T03:04:05.678Z"],
  ])("normalizes SOURCE_DATE_EPOCH value %j in nitro.json", async (value, expected) => {
    vi.stubEnv("SOURCE_DATE_EPOCH", value);
    vi.useFakeTimers();
    vi.setSystemTime("2025-01-01T00:00:00.000Z");

    const { info, saved } = await writeNitroJSON();

    expect(info.date).toBe(expected);
    expect(saved.date).toBe(expected);
  });

  it("accepts an ISO date, leap day, and an explicit timezone offset", async () => {
    for (const [value, expected] of [
      ["2024-01-02", "2024-01-02T00:00:00.000Z"],
      ["2024-02-29T23:59:59Z", "2024-02-29T23:59:59.000Z"],
      ["2024-01-02T03:04:05.678+05:30", "2024-01-01T21:34:05.678Z"],
      ["+275760-09-13T00:00:00.000Z", "+275760-09-13T00:00:00.000Z"],
      ["-271821-04-20T00:00:00.000Z", "-271821-04-20T00:00:00.000Z"],
    ] as const) {
      vi.stubEnv("SOURCE_DATE_EPOCH", value);
      const { info } = await writeNitroJSON();
      expect(info.date).toBe(expected);
    }
  });

  it.each([
    "2024-02-30T03:04:05Z",
    "2023-02-29T00:00:00Z",
    "2024-01-02T03:04:05",
    "2024-01-02T24:00:00Z",
    "2024-01-02T03:04:05+03:60",
    "-271821-04-19T00:00:00.000Z",
    "Tue, 02 Jan 2024 03:04:05 GMT",
  ])("rejects malformed or non-ISO timestamp %j", async (value) => {
    vi.stubEnv("SOURCE_DATE_EPOCH", value);
    await expect(writeNitroJSON()).rejects.toBeInstanceOf(TypeError);
  });

  it("rejects an invalid SOURCE_DATE_EPOCH value", async () => {
    vi.stubEnv("SOURCE_DATE_EPOCH", "not-a-date");

    const error = await writeNitroJSON().catch((error) => error);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain('Invalid `SOURCE_DATE_EPOCH` value "not-a-date"');
  });

  it("uses the current time when SOURCE_DATE_EPOCH is unset", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2025-01-01T00:00:00.000Z");

    const { info, saved } = await writeNitroJSON();

    expect(info.date).toBe("2025-01-01T00:00:00.000Z");
    expect(saved.date).toBe("2025-01-01T00:00:00.000Z");
  });
});
