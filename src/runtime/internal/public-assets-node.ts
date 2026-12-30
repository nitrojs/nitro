import { promises as fsp } from "node:fs";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import assets from "#nitro/virtual/public-assets-data";
import { ENCODING_EXTS } from "./public-assets.ts";

// Larger files are streamed: `fsp.readFile` refuses files over 2 GiB, and streaming
// responses lose their Content-Length on some runtimes, so small files stay buffered
const MAX_BUFFERED_SIZE = 2 ** 30;

const BUN_VIRTUAL_PATH = /[/\\](?:\$bunfs|~bun)[/\\]/i;

// Public dirs for compiled executables can sit beside the executable instead of
// next to the virtual server entry inside the single-file bundle.
function resolveAssetPath(assetPath: string): string {
  const main = (globalThis as any).__nitro_main__ as string | undefined;
  const publicDir =
    process.env.NITRO_PUBLIC_DIR ||
    (main && BUN_VIRTUAL_PATH.test(main)
      ? resolve(dirname(process.execPath), "public")
      : undefined);
  if (publicDir) {
    const normalized = assetPath.replaceAll("\\", "/");
    const marker = normalized.lastIndexOf("/public/");
    const relative = marker >= 0 ? assetPath.slice(marker + "/public/".length) : assetPath;
    return resolve(publicDir, relative);
  }
  return main ? resolve(dirname(fileURLToPath(main)), assetPath) : assetPath;
}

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
  const path = resolveAssetPath(assetPath);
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
