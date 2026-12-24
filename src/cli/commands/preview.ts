import { defineCommand } from "citty";
import { resolve } from "pathe";
import { commonArgs } from "../common.ts";
import { resolveEntryPort } from "../_port.ts";
import { applyPreviewDotEnv, startPreview } from "../../preview.ts";
import { serve } from "srvx";
import { loggerMiddleware } from "srvx/log";

export default defineCommand({
  meta: {
    name: "preview",
    description: "Start a local server to preview the built server",
  },
  args: {
    ...commonArgs,
    port: { type: "string", description: "specify port" },
    host: { type: "string", description: "specify hostname" },
  },
  async run({ args }) {
    const rootDir = resolve((args.dir || args._dir || ".") as string);

    // Apply .env before srvx resolves the listen port from `process.env.PORT`
    await applyPreviewDotEnv(rootDir);

    const server = serve({
      fetch(req) {
        return preview.fetch(req);
      },
      middleware: [loggerMiddleware()],
      gracefulShutdown: false,
      port: args.port || process.env.NITRO_PORT || process.env.PORT || 3000,
      hostname: args.host,
      // Listen once the build output is loaded
      manual: true,
    });

    const preview = await startPreview({
      rootDir,
      loader: { srvxServer: server },
    });

    // The server is created before the build output is loaded (which attaches to it)
    const { serveOptions } = server as { serveOptions?: { port?: number | string } };
    const port = args.port ? undefined : resolveEntryPort(preview.port);
    if (port !== undefined && serveOptions) {
      serveOptions.port = port;
    }
    await server.serve();

    if (preview.upgrade) {
      server.node?.server?.on("upgrade", (req, socket, head) => {
        preview.upgrade!(req, socket, head);
      });
    }

    process.on("SIGINT", async () => {
      await server.close();
      await preview.close();
      process.exit(0);
    });
  },
});
