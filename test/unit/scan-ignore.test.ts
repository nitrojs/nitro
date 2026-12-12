import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanPlugins } from "../../src/scan.ts";
import type { Nitro } from "nitro/types";

let root: string;
let dir: string;

describe("scan ignore", () => {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "nitro-scan-ignore-"));
    dir = join(root, "app");
    mkdirSync(join(dir, "plugins"), { recursive: true });
    mkdirSync(join(root, "sibling"));
    writeFileSync(join(dir, "plugins/example.ts"), "export default {}");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  // Bun does not apply `syncBuiltinESMExports` to the patched `fs.readdir`
  it.skipIf(process.versions.bun)(
    "does not crawl parent directories for `../` ignore patterns",
    async () => {
      const nitro = {
        options: { scanDirs: [dir], ignore: ["../vendor", "!../other"] },
        logger: console,
      } as unknown as Nitro;

      const readDirs: string[] = [];
      const readdir = fs.readdir;
      fs.readdir = ((path: string, ...args: any[]) => {
        readDirs.push(resolve(String(path)));
        return (readdir as any)(path, ...args);
      }) as typeof fs.readdir;
      syncBuiltinESMExports();
      try {
        const files = await scanPlugins(nitro);
        expect(files.map((f) => f.slice(dir.length + 1))).toEqual(["plugins/example.ts"]);
      } finally {
        fs.readdir = readdir;
        syncBuiltinESMExports();
      }

      expect(readDirs.length).toBeGreaterThan(0);
      expect(readDirs.filter((p) => !p.startsWith(dir))).toEqual([]);
    }
  );
});
