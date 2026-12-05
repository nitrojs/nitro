import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import createEtag from "etag";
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
    // Larger than the default 64 KiB stream chunk, so it is hashed in several pieces
    ["several chunks", Buffer.alloc(300_000, "nitro")],
  ])("matches the etag package for %s content", async (_name, content) => {
    const path = join(dir, "file");
    await writeFile(path, content);
    expect(await getFileEtag(path, content.byteLength)).toBe(createEtag(content));
  });

  it("matches the known etag of an empty file", async () => {
    const path = join(dir, "empty");
    await writeFile(path, "");
    expect(await getFileEtag(path, 0)).toBe('"0-2jmj7l5rSw0yVb/vlWAYkK/YBwk"');
  });
});
