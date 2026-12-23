import { describe, it, expect, vi, beforeEach } from "vitest";
import { gt, prerelease, valid as semverValid } from "semver";

vi.mock("node:fs", () => ({
  promises: {
    readFile: vi.fn(),
    writeFile: vi.fn(),
  },
}));

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

function mockRegistry(versions: string[]) {
  fetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({ versions: Object.fromEntries(versions.map((v) => [v, {}])) }),
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  fetchMock.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("fmtDate", async () => {
  const { fmtDate } = await import("../../scripts/bump-version.ts");

  it("formats date as YYMMDD", () => {
    expect(fmtDate(new Date("2026-03-11"))).toBe("260311");
    expect(fmtDate(new Date("2025-01-05"))).toBe("250105");
  });
});

describe("resolveVersion", async () => {
  const { resolveVersion } = await import("../../scripts/bump-version.ts");

  const cases = [
    { name: "no existing versions", existing: [], expected: "3.0.26031100" },
    { name: "one existing version", existing: ["3.0.26031100"], expected: "3.0.26031101" },
    {
      name: "multiple existing versions",
      existing: ["3.0.26031100", "3.0.26031109"],
      expected: "3.0.26031110",
    },
    { name: "other dates only", existing: ["3.0.26031000"], expected: "3.0.26031100" },
    {
      name: "same-day prereleases",
      existing: ["3.0.260311-beta", "3.0.260311-rc.2"],
      expected: "3.0.26031100",
    },
  ];

  for (const { name, existing, expected } of cases) {
    it(`${name}: ${existing.join(", ") || "(none)"} → ${expected}`, async () => {
      mockRegistry(existing);
      const version = await resolveVersion("nitro", "260311");
      expect(version).toBe(expected);
      expect(semverValid(version)).toBe(version);
      expect(prerelease(version)).toBeNull();
      for (const v of existing) {
        expect(gt(version, v)).toBe(true);
      }
    });
  }

  it("throws when the release numbers of the day are used up", async () => {
    mockRegistry(["3.0.26031199"]);
    await expect(resolveVersion("nitro", "260311")).rejects.toThrow("No release numbers left");
  });
});
