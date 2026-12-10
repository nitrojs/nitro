import { createReadStream, promises as fsp } from "node:fs";
import { createHash } from "node:crypto";
import { etag as createEtag } from "etag";

// Small files are read in one go, which is faster than streaming them
const MAX_BUFFERED_SIZE = 16 * 1024 * 1024;

/**
 * Compute the same strong ETag as the `etag` package does for a buffer
 * (`"<byte length in base32>~<sha256 in base64url>"`), but hash large files as a
 * stream so they never have to fit into memory (`fs.readFile` refuses files over 2 GiB).
 */
export async function getFileEtag(path: string, opts: { size?: number } = {}): Promise<string> {
  const size = opts.size ?? (await fsp.stat(path)).size;
  if (size <= MAX_BUFFERED_SIZE) {
    return createEtag(await fsp.readFile(path));
  }
  const hash = createHash("sha256");
  let streamedSize = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
    streamedSize += (chunk as Buffer).byteLength;
  }
  return `"${streamedSize.toString(32)}~${hash.digest("base64url")}"`;
}
