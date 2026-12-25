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
      // `/guide` is a file in one public dir and a directory in another
      "/guide": asset("/public/guide"),
      "/guide/index.html": asset("/layer/public/guide/index.html"),
      // A directory named `index.html`
      "/nested/index.html/index.html": asset("/public/nested/index.html/index.html"),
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

  it("falls back to the directory index when the file of the same id is missing", () => {
    files.add("/public/guide").add("/layer/public/guide/index.html");
    expect(resolveAsset("/guide", [""])?.id).toBe("/guide");
    files.delete("/public/guide");
    expect(hasAsset("/guide")).toBe(true);
    expect(isAssetFile("/guide")).toBe(true);
    expect(resolveAsset("/guide", [""])?.id).toBe("/guide/index.html");
    files.clear();
    expect(hasAsset("/guide")).toBe(false);
  });

  it("does not apply the directory index twice", () => {
    files.add("/public/nested/index.html/index.html");
    expect(hasAsset("/nested/index.html")).toBe(true);
    expect(hasAsset("/nested")).toBe(false);
    expect(resolveAsset("/nested", [""])).toBeUndefined();
  });
});
