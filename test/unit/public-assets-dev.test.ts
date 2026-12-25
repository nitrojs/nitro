import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasAsset,
  isAssetFile,
  resolveAsset,
} from "../../src/runtime/internal/public-assets-dev.ts";

const { files, manifest } = vi.hoisted(() => {
  const asset = (path: string) => ({ type: "text/plain", etag: "", mtime: "", size: 0, path });
  return {
    files: new Set<string>(),
    manifest: {
      "/a.txt": asset("/public/a.txt"),
      "/index.html": asset("/public/index.html"),
      "/docs/index.html": asset("/public/docs/index.html"),
    },
  };
});

vi.mock("#nitro/virtual/public-assets-data", () => ({ default: manifest }));
vi.mock("node:fs", () => ({ existsSync: (path: string) => files.has(path) }));

describe("dev public assets lookup", () => {
  beforeEach(() => {
    files.clear();
  });

  it.each([
    ["/a.txt", "/a.txt"],
    ["/", "/index.html"],
    ["/docs", "/docs/index.html"],
  ])("treats `%s` as absent while its file is missing", (id, entryId) => {
    const expectExists = (exists: boolean) => {
      expect(hasAsset(id)).toBe(exists);
      expect(isAssetFile(id)).toBe(exists);
      expect(resolveAsset(id, ["br", ""])?.id).toBe(exists ? entryId : undefined);
    };
    expectExists(false);
    files.add(`/public${entryId}`);
    expectExists(true);
    files.clear();
    expectExists(false);
  });

  it("matches directory urls with a trailing slash", () => {
    expect(isAssetFile("/docs/")).toBe(false);
    files.add("/public/docs/index.html");
    expect(isAssetFile("/docs/")).toBe(true);
    expect(isAssetFile("/a.txt/")).toBe(false);
  });
});
