import type { NitroConfig } from "nitro/types";
import { isDebug, isTest } from "std-env";
import { version as nitroVersion } from "#nitro/meta";

export const NitroDefaults: NitroConfig = {
  // General
  compatibilityDate: "latest",
  debug: isDebug,
  logLevel: isTest ? 1 : 3,
  runtimeConfig: { app: {}, nitro: {} },

  // Dirs
  serverDir: false,
  scanDirs: [],
  buildDir: `node_modules/.nitro`,
  output: {
    dir: "{{ rootDir }}/.output",
    serverDir: "{{ output.dir }}/server",
    publicDir: "{{ output.dir }}/public",
  },

  // Features
  features: {},
  experimental: {},
  kv: {},
  devStorage: {},
  cache: {},
  publicAssets: [],
  serverAssets: [],
  plugins: [],
  tasks: {},
  services: {},
  scheduledTasks: {},
  scheduler: {},
  virtual: {},
  responseCompression: false,
  compressPublicAssets: false,
  assetsMtime: true,
  ignore: [],
  scanSuffixes: [],
  wasm: {},

  // Dev
  dev: false,
  devServer: { watch: [] },
  watchOptions: { ignoreInitial: true },
  devProxy: {},

  // Logging
  logging: {
    compressedSizes: true,
    buildSuccess: true,
  },

  // Routing
  baseURL: process.env.NITRO_APP_BASE_URL || "/",
  handlers: [],
  devHandlers: [],
  errorHandler: undefined,
  routes: {},
  routeRules: {},
  prerender: {
    autoSubfolderIndex: true,
    concurrency: 1,
    interval: 0,
    failOnError: false,
    crawlLinks: false,
    ignore: [],
    routes: [],
  },

  // Builder
  builder: undefined,
  buildPlugins: [],
  replace: {},
  inject: {},
  polyfills: [],
  builtinModules: [],
  node: true,
  sourcemap: false,
  traceDeps: [],

  // Advanced
  typescript: {
    tsConfig: undefined,
    tsconfigPaths: true,
  },
  hooks: {},
  commands: {},

  // Framework
  framework: {
    name: "nitro",
    version: nitroVersion,
  },
};
