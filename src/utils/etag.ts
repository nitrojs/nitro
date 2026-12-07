import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";

/**
 * Compute the same strong ETag as the `etag` package does for a buffer
 * (`"<byte length in base32>~<sha256 in base64url>"`), but hash the file as a
 * stream so it never has to fit into memory (`fs.readFile` refuses files over 2 GiB).
 */
export async function getFileEtag(path: string): Promise<string> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).byteLength;
  }
  return `"${size.toString(32)}~${hash.digest("base64url")}"`;
}
