import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { etag as createEtag } from "etag";
import { join } from "pathe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getFileEtag } from "../../src/utils/etag.ts";

describe("getFileEtag", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "nitro-etag-"));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each([
    ["empty", Buffer.alloc(0)],
    ["text", Buffer.from("hello world\n")],
    ["multi-byte text", Buffer.from("héllo wörld ✓")],
    ["several stream chunks", Buffer.alloc(300_000, "nitro")],
    // Larger than the size up to which files are read in one go, so it is streamed
    ["streamed", Buffer.alloc(17 * 1024 * 1024, "nitro")],
  ])("matches the etag package for %s content", async (_name, content) => {
    const path = join(dir, "file");
    await writeFile(path, content);
    expect(await getFileEtag(path)).toBe(createEtag(content));
  });

  it("matches the known etag of an empty file", async () => {
    const path = join(dir, "empty");
    await writeFile(path, "");
    expect(await getFileEtag(path)).toBe('"0~47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU"');
  });
});
