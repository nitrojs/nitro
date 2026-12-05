import { promises as fsp } from "node:fs";
import { glob } from "tinyglobby";
import mime from "mime";
import type { Nitro } from "nitro/types";
import { resolve } from "pathe";
import { getFileEtag } from "../../utils/etag.ts";

interface ResolvedAsset {
  fsPath: string;
  meta: {
    type?: string;
    etag?: string;
    mtime?: string;
  };
}

export default function serverAssets(nitro: Nitro) {
  return {
    id: "#nitro/virtual/server-assets",
    template: async () => {
      if (nitro.options.dev || nitro.options.preset === "nitro-prerender") {
        return /* js */ `
          import { createStorage } from 'unstorage'
          import fsDriver from 'unstorage/drivers/fs'
          const serverAssets = ${JSON.stringify(nitro.options.serverAssets)}
          export const assets = createStorage()
          for (const asset of serverAssets) {
            assets.mount(asset.baseName, fsDriver({ base: asset.dir, ignore: (asset?.ignore || []) }))
          }`;
      }

      // Scan all assets
      const assets: Record<string, ResolvedAsset> = {};
      for (const asset of nitro.options.serverAssets) {
        const files = await glob(asset.pattern || "**/*", {
          cwd: asset.dir,
          absolute: false,
          ignore: asset.ignore,
        });
        for (const _id of files) {
          const fsPath = resolve(asset.dir, _id);
          const id = asset.baseName + "/" + _id;
          assets[id] = { fsPath, meta: {} };
          // @ts-ignore TODO: Use mime@2 types
          let type = mime.getType(id) || "text/plain";
          if (type.startsWith("text")) {
            type += "; charset=utf-8";
          }
          const stat = await fsp.stat(fsPath);
          const etag = await getFileEtag(fsPath, stat.size);
          const { assetsMtime } = nitro.options;
          const mtime =
            assetsMtime === false
              ? undefined
              : assetsMtime instanceof Date
                ? assetsMtime.toJSON()
                : stat.mtime.toJSON();
          assets[id].meta = { type, etag, mtime };
        }
      }
      return /* js */ `
const _assets = {\n${Object.entries(assets)
        .map(
          ([id, asset]) =>
            `  [${JSON.stringify(normalizeKey(id))}]: {\n    import: () => import(${JSON.stringify(
              "raw:" + asset.fsPath
            )}).then(r => r.default || r),\n    meta: ${JSON.stringify(asset.meta)}\n  }`
        )
        .join(",\n")}\n}

const normalizeKey = ${normalizeKey.toString()}

export const assets = {
  getKeys() {
    return Promise.resolve(Object.keys(_assets))
  },
  hasItem (id) {
    id = normalizeKey(id)
    return Promise.resolve(id in _assets)
  },
  getItem (id) {
    id = normalizeKey(id)
    return Promise.resolve(_assets[id] ? _assets[id].import() : null)
  },
  getMeta (id) {
    id = normalizeKey(id)
    return Promise.resolve(_assets[id] ? _assets[id].meta : {})
  }
}
`;
    },
  };
}

// Same as `normalizeKey` from `unstorage` (inlined so that it is only installed when used)
function normalizeKey(key: string): string {
  if (!key) {
    return "";
  }
  return key.split("?")[0]?.replace(/[/\\]/g, ":").replace(/:+/g, ":").replace(/^:|:$/g, "") || "";
}
