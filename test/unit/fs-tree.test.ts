import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { join, relative, resolve } from "pathe";
import { glob } from "tinyglobby";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateFSTree } from "../../src/utils/fs-tree.ts";

// generateFSTree prints nothing under test
vi.mock("std-env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("std-env")>()),
  isTest: false,
}));

vi.mock("tinyglobby", async (importOriginal) => {
  const actual = await importOriginal<typeof import("tinyglobby")>();
  return { ...actual, glob: vi.fn(actual.glob) };
});

const { gzipSize } = vi.hoisted(() => ({
  gzipSize: vi.fn(async (input: Uint8Array) => input.byteLength / 2),
}));
vi.mock("gzip-size", () => ({ gzipSize }));

const globMock = vi.mocked(glob);

describe("generateFSTree", () => {
  let dir: string;

  beforeEach(async () => {
    gzipSize.mockClear();
    globMock.mockClear();
    dir = await realpath(await mkdtemp(join(tmpdir(), "nitro-fs-tree-")));
    await writeFile(join(dir, "index.mjs"), "a".repeat(1000));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function tree(compressedSizes = true) {
    return stripVTControlCharacters((await generateFSTree(dir, { compressedSizes })) || "");
  }

  it.each([false, true])(
    "reports exact byte sizes for nested and duplicate files (compressedSizes: %s)",
    async (compressedSizes) => {
      await mkdir(join(dir, "nested/deep"), { recursive: true });
      await writeFile(join(dir, "nested/deep/duplicate.js"), "same bytes");
      await writeFile(join(dir, "nested/duplicate.js"), "same bytes");
      await writeFile(join(dir, "nested/unicode.js"), "💚");
      await writeFile(join(dir, "nested/ignored.map"), "x".repeat(2048));
      await writeFile(join(dir, "z-last.bin"), Buffer.from([0, 255, 0, 127, 1, 254]));

      const text = await tree(compressedSizes);
      const root = relative(process.cwd(), resolve(dir));
      const files = [
        ["index.mjs", "1 kB", "500 B"],
        ["nested/deep/duplicate.js", "10 B", "5 B"],
        ["nested/duplicate.js", "10 B", "5 B"],
        ["nested/unicode.js", "4 B", "2 B"],
        ["z-last.bin", "6 B", "3 B"],
      ];
      const expectedFiles = files
        .map(
          ([file, size, gzip], index) =>
            `  ${index === files.length - 1 ? "└─" : "├─"} ${join(root, file)} (${size})` +
            (compressedSizes ? ` (${gzip} gzip)` : "") +
            "\n"
        )
        .join("");

      expect(text).toBe(
        expectedFiles + `Σ Total size: 1.03 kB${compressedSizes ? " (515 B gzip)" : ""}\n`
      );
      expect(gzipSize).toHaveBeenCalledTimes(compressedSizes ? files.length : 0);
    }
  );

  it("reports gzip sizes of the listed files", async () => {
    const text = await tree();

    expect(text).toContain("index.mjs (1 kB) (500 B gzip)");
    expect(text).toContain("Σ Total size: 1 kB (500 B gzip)\n");
  });

  it("skips gzip sizes when the output has node_modules", async () => {
    await mkdir(join(dir, "node_modules/dep"), { recursive: true });
    await writeFile(join(dir, "node_modules/dep/index.js"), "b".repeat(3000));

    const text = await tree();

    expect(gzipSize).not.toHaveBeenCalled();
    expect(text).not.toContain("node_modules/dep");
    expect(text).toContain("index.mjs (1 kB)\n");
    expect(text).toContain("Σ Total size: 4 kB\n");
  });

  it.skipIf(process.platform === "win32")(
    "does not include file, directory, or broken symlinks",
    async () => {
      await mkdir(join(dir, "nested"));
      await writeFile(join(dir, "nested/target.js"), Buffer.from([0, 255, 1, 2, 3]));
      await symlink(join(dir, "nested/target.js"), join(dir, "linked.js"));
      await symlink(join(dir, "nested"), join(dir, "linked-directory"));
      await symlink(join(dir, "missing.js"), join(dir, "broken.js"));

      const text = await tree(false);
      const root = relative(process.cwd(), resolve(dir));

      expect(text).toBe(
        `  ├─ ${join(root, "index.mjs")} (1 kB)\n` +
          `  └─ ${join(root, "nested/target.js")} (5 B)\n` +
          "Σ Total size: 1 kB\n"
      );
    }
  );

  it.each([false, true])(
    "logs and omits files that disappear after discovery (compressedSizes: %s)",
    async (compressedSizes) => {
      globMock.mockImplementationOnce(async () => ["index.mjs", "missing.js"]);
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

      try {
        const text = await tree(compressedSizes);
        const root = relative(process.cwd(), resolve(dir));

        expect(text).toBe(
          `  └─ ${join(root, "index.mjs")} (1 kB)` +
            (compressedSizes ? " (500 B gzip)" : "") +
            `\nΣ Total size: 1 kB${compressedSizes ? " (500 B gzip)" : ""}\n`
        );
        expect(consoleError).toHaveBeenCalledOnce();
        expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({ code: "ENOENT" }));
      } finally {
        consoleError.mockRestore();
      }
    }
  );

  it("omits a discovered path that is no longer a file", async () => {
    globMock.mockImplementationOnce(async () => ["directory"]);
    await mkdir(join(dir, "directory"));

    await expect(tree(false)).resolves.toBe("Σ Total size: 0 B\n");
  });
});
