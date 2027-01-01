import type { NitroOptions } from "./config.ts";

export interface NitroImportMeta {
  dev?: boolean;
  envName?: string;
  preset?: NitroOptions["preset"];
  prerender?: boolean;
  nitro?: boolean;
  server?: boolean;
  client?: boolean;
  baseURL?: string;
  runtimeConfig?: Record<string, any>;
  _asyncContext?: boolean;
  _tasks?: boolean;
  _websocket?: boolean;
  _responseCompression?: boolean;
  _responseCompressionOptions?: import("./srvx.ts").ResponseCompressionOptions;
}

declare global {
  interface ImportMeta extends NitroImportMeta {}
}

// eslint-disable-next-line unicorn/require-module-specifiers
export type {};
