import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";

/**
 * Compute the same strong ETag as the `etag` package does for a buffer
 * (`"<byte length in hex>-<sha1 in base64, first 27 chars>"`), but hash the
 * file as a stream so it never has to fit into memory (`fs.readFile` refuses
 * files over 2 GiB).
 */
export async function getFileEtag(path: string, size: number): Promise<string> {
  const hash = createHash("sha1");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
  }
  return `"${size.toString(16)}-${hash.digest("base64").slice(0, 27)}"`;
}
