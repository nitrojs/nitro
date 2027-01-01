import { defineNitroPreset } from "../_utils/preset.ts";
import { nodeCluster } from "./cluster.ts";
import { writeSourceMapLauncher } from "./_launcher.ts";

const nodeServer = defineNitroPreset(
  {
    entry: "./node/runtime/node-server",
    serveStatic: true,
    commands: {
      preview: "node ./server/index.mjs",
    },
    hooks: {
      compiled(nitro) {
        if (nitro.options.preset !== "node-cluster") {
          return writeSourceMapLauncher(nitro, { middleware: false });
        }
      },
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
    hooks: {
      compiled(nitro) {
        return writeSourceMapLauncher(nitro, { middleware: true });
      },
    },
  },
  {
    name: "node-middleware" as const,
  }
);

export default [nodeServer, nodeCluster, nodeMiddleware] as const;
