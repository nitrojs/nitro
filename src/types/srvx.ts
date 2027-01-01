import type { ServerOptions, ServerRequest } from "srvx";

export type { ServerRequest, ServerRequestContext, ServerRuntimeContext } from "srvx";

export interface ResponseCompressionOptions {
  /**
   * Minimum response size in bytes. Smaller responses preserve their payload and authored metadata.
   * Unknown-length responses reconstructed for identity replay may use different HTTP transfer
   * framing, such as chunked encoding.
   *
   * @default 1024
   */
  minLength?: number;
}

/**
 * Default export of a server entry (`server.ts`).
 *
 * `fetch` handles requests no route matched (return nothing to continue to the renderer).
 * It is optional, for entries that only run startup logic or set server options.
 * Other options are passed to the srvx server of the `node`, `bun` and `deno` presets.
 *
 * Only server options that are safe to ignore by other presets (and explicit runtime specific
 * `node`, `bun` and `deno` options) are supported. Options that change request handling
 * (`middleware`, `plugins`, `error`) are not, as they would not apply to serverless presets or
 * `nitroApp.fetch`.
 *
 * @see https://nitro.build/docs/server-entry
 */
export interface NitroServerEntry extends Pick<
  ServerOptions,
  | "port"
  | "hostname"
  | "reusePort"
  | "protocol"
  | "tls"
  | "silent"
  | "gracefulShutdown"
  | "maxRequestBodySize"
  | "trustProxy"
  | "node"
  | "bun"
  | "deno"
> {
  fetch?: (request: ServerRequest) => Response | undefined | Promise<Response | undefined>;
}
