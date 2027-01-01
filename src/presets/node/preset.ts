import { defineNitroPreset } from "../_utils/preset.ts";
import { nodeCluster } from "./cluster.ts";

const nodeServer = defineNitroPreset(
  {
    entry: "./node/runtime/node-server",
    serveStatic: true,
    sourcemap: true,
    commands: {
      preview: "node ./server/index.mjs",
    },
  },
  {
    name: "node-server" as const,
    aliases: ["node"],
  }
);

const nodeMiddleware = defineNitroPreset(
  {
    entry: "./node/runtime/node-middleware",
    sourcemap: true,
  },
  {
    name: "node-middleware" as const,
  }
);

export default [nodeServer, nodeCluster, nodeMiddleware] as const;
