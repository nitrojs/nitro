import type { MessageMetadata, send } from "@vercel/queue";
import type { OptionalDepType } from "../../types/_utils.ts";

/**
 * Vercel Build Output Configuration
 * @see https://vercel.com/docs/build-output-api/v3
 */
export interface VercelBuildConfigV3 {
  version: 3;
  routes?: (
    | {
        src: string;
        dest?: string;
        headers?: Record<string, string>;
        continue?: boolean;
        status?: number;
      }
    | {
        handle: string;
      }
  )[];
  images?: {
    sizes: number[];
    domains: string[];
    remotePatterns?: {
      protocol?: "http" | "https";
      hostname: string;
      port?: string;
      pathname?: string;
    }[];
    minimumCacheTTL?: number;
    formats?: ("image/avif" | "image/webp")[];
    dangerouslyAllowSVG?: boolean;
    contentSecurityPolicy?: string;
  };
  wildcard?: Array<{
    domain: string;
    value: string;
  }>;
  overrides?: Record<
    string,
    {
      path?: string;
      contentType?: string;
    }
  >;
  cache?: string[];
  bypassToken?: string;
  framework?: {
    version: string;
  };
  crons?: {
    path: string;
    schedule: string;
  }[];
  /** Vercel Schedules, keyed by schedule name. */
  schedules?: Record<string, VercelSchedule>;
}

/**
 * Vercel Schedules definition in the Build Output API, keyed by its name in `schedules`
 * @see https://vercel.com/docs/schedules
 */
export type VercelSchedule = {
  /** Cron expression. */
  schedule: string;
  /** IANA timezone the cron expression is evaluated in. Defaults to UTC. */
  timezone?: string;
  /** Maximum random delay in minutes, from 1 to 15. */
  jitter?: number;
} & ({ function: string } | { path: string; requestMethod?: "GET" | "POST" } | { topic: string });

/**
 * https://vercel.com/docs/build-output-api/primitives#serverless-function-configuration
 * https://vercel.com/docs/build-output-api/primitives#node.js-config
 */
export interface VercelServerlessFunctionConfig {
  /**
   * Amount of memory (RAM in MB) that will be allocated to the Serverless Function.
   */
  memory?: number;

  /**
   * Specifies the instruction set "architecture" the Vercel Function supports.
   *
   * Either `x86_64` or `arm64`. The default value is `x86_64`
   */
  architecture?: "x86_64" | "arm64";

  /**
   * Maximum execution duration (in seconds) that will be allowed for the Serverless Function. `max` automatically sets the duration to the maximum allowed value.
   */
  maxDuration?: number | "max";

  /**
   * Map of additional environment variables that will be available to the Vercel Function,
   * in addition to the env vars specified in the Project Settings.
   */
  environment?: Record<string, string>;

  /**
   * List of Vercel Regions where the Vercel Function will be deployed to.
   */
  regions?: string[];

  /**
   * True if a custom runtime has support for Lambda runtime wrappers.
   */
  supportsWrapper?: boolean;

  /**
   * When true, the Serverless Function will stream the response to the client.
   */
  supportsResponseStreaming?: boolean;

  /**
   * Enables source map generation.
   */
  shouldAddSourcemapSupport?: boolean;

  /**
   * The runtime to use. Defaults to `engines` in `package.json`, then `bunVersion` in `vercel.json`, then the runtime used to build.
   */
  runtime?: "nodejs22.x" | "nodejs24.x" | "nodejs26.x" | "bun1.x" | "bun1.4.x" | (string & {});

  /**
   * Experimental trigger configuration (e.g., Vercel Queues).
   */
  experimentalTriggers?: VercelFunctionTrigger[];

  /**
   * Glob pattern(s) of files to remove from the function, matched against the built function
   * output (`index.mjs`, `_chunks/`, `node_modules/`, ...), not source paths
   * (e.g. `node_modules/sharp/**`). Patterns starting with `!` keep the files they match, and a
   * pattern that names a directory removes all of it. The function handler cannot be removed.
   *
   * Symlinks are not followed: a pattern that matches a symlink removes the link only.
   * Dependencies with multiple versions in the bundle are stored in `node_modules/.nf3/<name>@<version>/`.
   * Removing a dependency doesn't remove the dependencies only it imports.
   *
   * Make sure the function never loads an excluded file at runtime.
   *
   * Nitro applies it at build time. It is not written to `.vc-config.json`.
   */
  excludeFiles?: string | string[];

  [key: string]: unknown;
}

export type VercelFunctionTrigger =
  | {
      type: "queue/v2beta";
      topic: string;
      retryAfterSeconds?: number;
      initialDelaySeconds?: number;
      consumer?: string;
    }
  | {
      type: "schedule/v1beta";
    };

export interface VercelOptions {
  config?: VercelBuildConfigV3;

  /**
   * If you have enabled skew protection in the Vercel dashboard, it will
   * be enabled by default.
   *
   * You can disable the Nitro integration by setting this option to `false`.
   */
  skewProtection?: boolean;

  /**
   * Emit content-addressed build assets as [immutable static files](https://vercel.com/docs/skew-protection).
   *
   * Immutable assets are served from the reserved `/_vercel/immutable/` base
   * (without the deployment-scoped `?dpl` query), so they can be shared across
   * deployments to improve cross-deployment caching. Nitro also writes an
   * `immutable.json` manifest listing each emitted immutable file.
   *
   * Opt in by setting this to `true` or the `NITRO_VERCEL_IMMUTABLE_STATIC_FILES_ENABLED`
   * environment variable. When building on Vercel, immutable output is only
   * produced if the deployment supports it (`VERCEL_IMMUTABLE_STATIC_FILES_ENABLED`);
   * otherwise it is skipped with a warning.
   *
   * @default false
   */
  immutableStaticFiles?: boolean;

  /**
   * Serve `404.html` statically for unmatched routes instead of invoking the fallback function.
   *
   * When enabled and a `404.html` exists in the public output directory, Nitro generates a catch-all
   * route that serves the static file with status 404, avoiding function invocations for missing paths.
   * This applies only to non-static builds without a root ISR catch-all (`routeRules["/**"].isr`).
   * This is useful for fully prerendered sites where the fallback function would only render a 404 page.
   *
   * The `404.html` file can be:
   * - Prerendered at the `/404.html` route.
   * - Prerendered at the `/404` route with `prerender.autoSubfolderIndex` set to `false`
   *   (the default `true` writes it to `404/index.html`).
   * - Copied from `public/404.html` via `copyPublicAssets`.
   *
   * When `baseURL` is set, the public output directory is `static/<baseURL>`: the file is still
   * `404.html` inside it and the catch-all route rewrites unmatched requests to `<baseURL>/404.html`.
   *
   * @default false
   * @see https://vercel.com/docs/build-output-api/v3/configuration#routes
   */
  staticNotFound?: boolean;

  functions?: VercelServerlessFunctionConfig;

  /**
   * Handler format to use for Vercel Serverless Functions.
   *
   * Using `node` format enables compatibility with Node.js specific APIs in your Nitro application (e.g., `req.runtime.node`).
   *
   * Possible values are: `web` (default) and `node`.
   */
  entryFormat?: "web" | "node";

  /**
   * The route path for the Vercel cron handler endpoint.
   *
   * When `experimental.tasks` and `scheduledTasks` are configured,
   * Nitro registers a cron handler at this path that Vercel invokes
   * on each scheduled cron trigger.
   *
   * @default "/_vercel/cron"
   * @see https://vercel.com/docs/cron-jobs
   */
  cronHandlerRoute?: string;

  /**
   * Run [`scheduledTasks`](https://nitro.build/docs/tasks#scheduled-tasks) with Vercel Schedules
   * instead of Vercel Cron Jobs. Nitro emits one schedule per task in the Build Output API.
   *
   * - `"private"`: every schedule targets a private function that runs the task. Only Vercel
   *   Schedules can invoke it, so there is no public cron endpoint and no `CRON_SECRET` is needed.
   * - `"public"`: every schedule targets the public cron handler route
   *   ({@link VercelOptions.cronHandlerRoute}), which keeps working for direct requests
   *   exactly like with Cron Jobs.
   *
   * Under `vercel dev`, the local Schedules broker runs scheduled tasks instead of the
   * in-process scheduler.
   *
   * Defaults to the `NITRO_VERCEL_SCHEDULES` environment variable (`private` or `public`).
   *
   * @experimental Vercel Schedules is in beta.
   * @default false
   */
  schedules?: "private" | "public" | false;

  /**
   * Vercel Queues configuration.
   *
   * Messages are delivered via the `vercel:queue` runtime hook.
   *
   * @example
   * ```ts
   * // nitro.config.ts
   * import { defineConfig } from "nitro";
   *
   * export default defineConfig({
   *   vercel: {
   *     queues: {
   *       triggers: [{ topic: "orders" }],
   *     },
   *   },
   * });
   * ```
   *
   * ```ts
   * // server/plugins/queues.ts
   * import { definePlugin } from "nitro";
   *
   * export default definePlugin((nitro) => {
   *   nitro.hooks.hook("vercel:queue", ({ message, metadata }) => {
   *     console.log(`Received message on ${metadata.topicName}:`, message);
   *   });
   * });
   * ```
   *
   * @see https://vercel.com/docs/queues
   */
  queues?: {
    /**
     * Route path for the queue consumer handler.
     * @default "/_vercel/queues/consumer"
     */
    handlerRoute?: string;
    /** Queue topic triggers to subscribe to. */
    triggers: Array<{
      topic: string;
      retryAfterSeconds?: number;
      initialDelaySeconds?: number;
    }>;
  };

  /**
   * Per-route function configuration overrides.
   *
   * Keys are route patterns (e.g., `/api/queues/*`, `/api/slow-routes/**`).
   * Values are partial {@link VercelServerlessFunctionConfig} objects.
   *
   * @example
   * ```ts
   * functionRules: {
   *   '/api/my-slow-routes/**': { maxDuration: 3600 },
   *   '/api/queues/fulfill-order': {
   *     experimentalTriggers: [{ type: 'queue/v2beta', topic: 'orders' }],
   *   },
   * }
   * ```
   */
  functionRules?: Record<string, VercelServerlessFunctionConfig>;
}

/**
 * https://vercel.com/docs/build-output-api/v3/primitives#prerender-configuration-file
 */
export type PrerenderFunctionConfig = {
  /**
   * Expiration time (in seconds) before the cached asset will be re-generated by invoking the Serverless Function. Setting the value to `false` means it will never expire.
   */
  expiration: number | false;

  /**
   * Option group number of the asset. Prerender assets with the same group number will all be re-validated at the same time.
   */
  group?: number;

  /** Random token assigned to the `__prerender_bypass` cookie when Draft Mode is enabled, in order to safely bypass the Edge Network cache */
  bypassToken?: string;

  /**
   * Name of the optional fallback file relative to the configuration file.
   */
  fallback?: string;

  /**
   * List of query string parameter names that will be cached independently. If an empty array, query values are not considered for caching. If undefined each unique query value is cached independently
   */
  allowQuery?: string[];

  /**
   * When `true`, the query string will be present on the `request` argument passed to the invoked function. The `allowQuery` filter still applies.
   *
   * Nitro sets this to `true` when the `isr` route rule has a non-empty `allowQuery` and no `passQuery`.
   */
  passQuery?: boolean;

  /**
   * (vercel)
   *
   * When `true`, expose the response body regardless of status code including error status codes. (default `false`)
   */
  exposeErrBody?: boolean;
};

declare module "nitro/types" {
  export interface NitroRuntimeHooks {
    "vercel:queue": (_: {
      message: unknown;
      metadata: OptionalDepType<MessageMetadata, VercelQueueMessageMetadata>;
      send: OptionalDepType<typeof send, VercelQueueSend>;
    }) => void;
  }
}

// Fallback `@vercel/queue` types, used when it is not installed

interface VercelQueueMessageMetadata {
  messageId: string;
  deliveryCount: number;
  createdAt: Date;
  expiresAt: Date;
  topicName: string;
  consumerGroup: string;
  region: string;
}

type VercelQueueSend = <T = unknown>(
  topicName: string,
  payload: T,
  options?: {
    idempotencyKey?: string;
    retentionSeconds?: number;
    delaySeconds?: number;
    headers?: Record<string, string>;
    region?: string;
    [key: string]: unknown;
  }
) => Promise<{ messageId: string | null }>;
