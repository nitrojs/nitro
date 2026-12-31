import { existsSync } from "node:fs";
import { joinURL, withoutTrailingSlash } from "ufo";
import * as manifest from "./public-assets.ts";
import type { PublicAssetsLookup } from "./public-assets.ts";

// The dev manifest is rendered at build time: entries whose file was deleted since are absent.
// It has no compressed copies.
export const resolveAsset: PublicAssetsLookup["resolveAsset"] = (id, encodings) => {
  const ids = [id, joinURL(id, "index.html")];
  return ids
    .map((assetId) => manifest.resolveAsset(assetId, encodings))
    .find((served) => served && ids.includes(served.id) && existsSync(served.asset.path));
};

export const hasAsset: PublicAssetsLookup["hasAsset"] = (id) => !!resolveAsset(id, [""]);

export const isAssetFile: PublicAssetsLookup["isAssetFile"] = (id) =>
  manifest.isAssetFile(id) && hasAsset(withoutTrailingSlash(id));

export const hasEncodedVariants: PublicAssetsLookup["hasEncodedVariants"] =
  manifest.hasEncodedVariants;
