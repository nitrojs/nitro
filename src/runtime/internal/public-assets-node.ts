import { promises as fsp } from "node:fs";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import assets from "#nitro/virtual/public-assets-data";
import { ENCODING_EXTS } from "./public-assets.ts";

// Larger files are streamed: `fsp.readFile` refuses files over 2 GiB, and streaming
// responses lose their Content-Length on some runtimes, so small files stay buffered
const MAX_BUFFERED_SIZE = 2 ** 30;

type Source = { path: string; size?: number; variants?: Record<string, { size: number }> };

/** Reads a public asset from the public dir (Node.js compatible runtimes only). */
export function readAsset(
  id: string,
  { encoding, range }: { encoding?: string; range?: { start: number; end: number } } = {}
): Promise<Uint8Array | ReadableStream<Uint8Array> | undefined> {
  const entry = (assets as Record<string, Source>)[id];
  const assetPath = entry.path + (encoding ? ENCODING_EXTS[encoding] : "");
  const size = (encoding ? entry.variants?.[encoding]?.size : entry.size) ?? 0;
  // Dev asset paths are absolute, and the Vite dev runner does not set `__nitro_main__`
  const main = (globalThis as any).__nitro_main__;
  const path = main ? resolve(dirname(fileURLToPath(main)), assetPath) : assetPath;
  // Public dirs might be pruned after the build (uploaded to a CDN, sourcemaps
  // stripped), so a manifest entry with no file behind it reads as absent, not broken.
  const read: Promise<Uint8Array | ReadableStream<Uint8Array>> =
    range || size > MAX_BUFFERED_SIZE ? readStream(path, range) : fsp.readFile(path);
  return read.catch((error) => {
    if (error?.code !== "ENOENT") {
      throw error;
    }
    return undefined;
  });
}

// Opened before streaming so a missing file still reads as absent
async function readStream(path: string, range?: { start: number; end: number }) {
  const handle = await fsp.open(path);
  return Readable.toWeb(
    handle.createReadStream(range && { start: range.start, end: range.end })
  ) as ReadableStream<Uint8Array>;
}
