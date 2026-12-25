import { existsSync } from "node:fs";
import { withoutTrailingSlash } from "ufo";
import * as manifest from "./public-assets.ts";
import type { PublicAssetsLookup } from "./public-assets.ts";

// The dev manifest is rendered at build time: entries whose file was deleted since are absent.
// It has no compressed copies.
export const resolveAsset: PublicAssetsLookup["resolveAsset"] = (id, encodings) => {
  const served = manifest.resolveAsset(id, encodings);
  return served && existsSync(served.asset.path) ? served : undefined;
};

export const hasAsset: PublicAssetsLookup["hasAsset"] = (id) => !!resolveAsset(id, [""]);

export const isAssetFile: PublicAssetsLookup["isAssetFile"] = (id) =>
  manifest.isAssetFile(id) && hasAsset(withoutTrailingSlash(id));

export const hasEncodedVariants: PublicAssetsLookup["hasEncodedVariants"] =
  manifest.hasEncodedVariants;
