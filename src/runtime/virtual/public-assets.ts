import type { PublicAsset } from "nitro/types";
import "./_runtime_warn.ts";

export const hasAsset: (id: string) => boolean = () => false;

export const hasEncodedVariants: (id: string) => boolean = () => false;

export const resolveAsset: (
  id: string,
  encodings: readonly string[]
) => { id: string; asset: PublicAsset } | undefined = () => undefined;

export const isPublicAssetURL: (id: string) => boolean = () => false;

export const isPublicAssetBaseURL: (id: string) => boolean = () => false;

export const readAsset: (
  id: string,
  opts?: { encoding?: string; range?: { start: number; end: number } }
) => Promise<Buffer | ReadableStream<Uint8Array>> = async () => {
  throw new Error("Asset not found");
};
