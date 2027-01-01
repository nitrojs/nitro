# Cloudflare

> Deploy Nitro apps to Cloudflare.

## Cloudflare Workers

**Preset:** `cloudflare_module`

:read-more{title="Cloudflare Workers" to="https://developers.cloudflare.com/workers/"}

::note
Integration with this provider is possible with [zero configuration](/deploy#zero-config-providers) supporting [workers builds (beta)](https://developers.cloudflare.com/workers/ci-cd/builds/).
::

The following shows an example `nitro.config.ts` file for deploying a Nitro app to Cloudflare Workers.

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
    preset: "cloudflare_module"
})
```

### Local Preview

You can use [Wrangler](https://github.com/cloudflare/workers-sdk/tree/main/packages/wrangler) to preview your app locally:

:pm-run{script="build"}

:pm-x{command="wrangler dev"}

### Manual Deploy

After building your application you can manually deploy it with Wrangler.

First make sure to be logged into your Cloudflare account:

:pm-x{command="wrangler login"}

Then you can deploy the application with:

:pm-x{command="wrangler deploy"}

::note
Nitro only reads a Wrangler config file (`wrangler.json`, `wrangler.jsonc` or `wrangler.toml`) from the project root, not from parent directories. In a monorepo where a parent directory has the config of another Worker, `wrangler deploy` refuses to run: use `nitro deploy`, or `wrangler deploy --config .output/server/wrangler.json`. `nitro preview` works too, but only loads `.dev.vars` when the project root has its own Wrangler config file.
::

### Static Single-Page Applications

Static-only builds with `cloudflare_module` generate `assets.not_found_handling: "single-page-application"` by default. This serves `/index.html` for unmatched navigation requests, enabling client-side routing. See [Cloudflare's SPA routing](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/) for its matching behavior.

**This changes the default 404 behavior for these builds.** To serve a `404.html` page instead, set `assets.not_found_handling: "404-page"` explicitly in `cloudflare.wrangler` or the project-root Wrangler configuration; use `"none"` to disable fallback handling. Explicit configuration takes precedence over this default. Regular `cloudflare_module` builds with a Worker and the Cloudflare Pages presets are unchanged.

### Static Asset Headers

Headers from [`routeRules`](/docs/routing#route-rules) are also written to a `_headers` file for static assets. Cloudflare joins the values of all rules that match a file, so a more specific rule detaches (`! name`) a header before it sets another value.

When deployed, Workers applies the rules in alphabetical order of their path. A rule that sorts before the broader one, such as `/` with `/**`, or `/p/0.txt` with `/p/:name`, cannot replace its headers for static assets: files matching both rules get the joined values, and so do other files of the broader rule when an even broader one sets the same header. Browsers ignore `Cross-Origin-Resource-Policy`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers with several values, so for these the rule that runs last (the broader one) wins instead. This also applies when the rule that sorts first is in your own `_headers` file. Nitro warns about it during the build.

Your own `_headers` rules are written after the generated ones, and their values are joined for the files they match. To replace a generated value instead, detach the header (`! name`) in your rule.

### Runtime Hooks

You can use the [runtime hooks](/docs/plugins#nitro-runtime-hooks) below to extend [Worker handlers](https://developers.cloudflare.com/workers/runtime-apis/handlers/).

:read-more{to="/docs/plugins#nitro-runtime-hooks"}

- [`cloudflare:scheduled`](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/)
- [`cloudflare:email`](https://developers.cloudflare.com/email-routing/email-workers/runtime-api/)
- [`cloudflare:queue`](https://developers.cloudflare.com/queues/configuration/javascript-apis/#consumer)
- [`cloudflare:tail`](https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/)
- `cloudflare:trace`
- `cloudflare:durable:init` (see [WebSockets with Durable Objects](#websockets-with-durable-objects))
- [`cloudflare:durable:alarm`](https://developers.cloudflare.com/durable-objects/api/alarms/) (see [WebSockets with Durable Objects](#websockets-with-durable-objects))

::note
The `cloudflare:queue` hook receives the message batch as `batch` and the `cloudflare:email` hook receives the incoming message as `message`.
::

### Durable Objects

Export your Durable Object classes from your [`server.ts`](/docs/server-entry) file. They work in your deployed Worker and during local development, including with Vite. You can also define them in other files and re-export them.

```ts [server.ts]
import { DurableObject } from "cloudflare:workers";

export class Counter extends DurableObject {
  async fetch() {
    const count = (await this.ctx.storage.get<number>("count")) || 0;
    await this.ctx.storage.put("count", count + 1);
    return Response.json({ count: count + 1 });
  }
}

export default {
  fetch() {},
};
```

::note
`server.ts` needs a default export. If you only use it for your Durable Objects, keep the empty `fetch` handler above so requests continue to your routes.
::

Declare the binding and Durable Object export in your Wrangler configuration:

```json [wrangler.json]
{
  "durable_objects": {
    "bindings": [{ "name": "COUNTER", "class_name": "Counter" }]
  },
  "exports": {
    "Counter": { "type": "durable-object", "storage": "sqlite" }
  }
}
```

Access the binding from a Nitro handler:

```ts [routes/counter.ts]
import { defineHandler } from "nitro";

export default defineHandler((event) => {
  const { COUNTER } = event.req.runtime!.cloudflare!.env;
  return COUNTER.get(COUNTER.idFromName("default")).fetch(event.req);
});
```

With Wrangler environments, declare the binding and export in the selected environment. Local Durable Object state persists in `.wrangler/state/v3`, including across development server reloads.

In development, Durable Objects share module state with your routes and pick up code changes without restarting the development server. A new class, or a class not declared in the Wrangler configuration, logs a warning.

To type the `COUNTER` binding with the `Counter` class, see [Typing bindings](#typing-bindings).

### Additional Exports

Other classes, such as Workflows or `WorkerEntrypoint`s, are exported from `server.ts` the same way:

```ts [server.ts]
import {
  WorkerEntrypoint,
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";

export class MyWorkflow extends WorkflowEntrypoint {
  async run(event: WorkflowEvent, step: WorkflowStep) {
    // ...
  }
}

export class MyEntrypoint extends WorkerEntrypoint {
  greet(name: string) {
    return `Hello ${name}`;
  }
}
```

Declare them in your Wrangler configuration, with a `workflows` binding or an `exports` entry:

```json [wrangler.json]
{
  "workflows": [{ "name": "my-workflow", "binding": "MY_WORKFLOW", "class_name": "MyWorkflow" }],
  "exports": {
    "MyEntrypoint": { "type": "worker" }
  }
}
```

### Scheduled Tasks (Cron Triggers)

When using [Nitro tasks](/docs/tasks) with `scheduledTasks`, Nitro automatically generates [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) in the wrangler config at build time.

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  preset: "cloudflare_module",
  experimental: {
    tasks: true,
  },
  scheduledTasks: {
    "* * * * *": ["cms:update"],
    "0 15 1 * *": ["db:cleanup"],
  }
})
```

No manual Wrangler configuration is needed. Nitro handles it for you.

### WebSockets with Durable Objects

:read-more{title="Durable Objects" to="https://developers.cloudflare.com/durable-objects/"}

[WebSocket](/docs/websocket) connections are handled by the Worker by default. Each connection is isolated, so [pub/sub](/docs/websocket#pubsub) is not supported.

The Worker entry also exports a `$DurableObject` class. When its binding is declared, WebSocket upgrades are forwarded to a single instance of it, so peers share pub/sub topics and connections can [hibernate](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#websocket-hibernation-api) (via [CrossWS](https://crossws.h3.dev/adapters/cloudflare#durable-objects)). Declare its binding and export in your Wrangler configuration:

```json [wrangler.json]
{
  "durable_objects": {
    "bindings": [
      {
        "name": "$DurableObject",
        "class_name": "$DurableObject"
      }
    ]
  },
  "exports": {
    "$DurableObject": { "type": "durable-object", "storage": "sqlite" }
  }
}
```

This also works during local development, including with Vite. Restart the development server after adding or removing the binding.

You can use the `cloudflare:durable:init` runtime hook to run code when the Durable Object is initialized, and the `cloudflare:durable:alarm` hook to handle [alarms](https://developers.cloudflare.com/durable-objects/api/alarms/).

::note
The `cloudflare_durable` preset is deprecated and builds the same output as `cloudflare_module`.
::

### Tracing

**🧪 Experimental!**

When the experimental [`tracingChannel`](/config/advanced#tracingchannel) option is enabled, the Cloudflare presets report Nitro's tracing-channel events (h3 routes and middleware, srvx, unstorage operations, db0 queries, …) as [custom spans](https://developers.cloudflare.com/workers/observability/traces/custom-spans/), alongside Cloudflare's automatic instrumentation (fetch calls, KV reads, D1 queries, …), with no OpenTelemetry SDK required.

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  preset: "cloudflare_module",
  tracingChannel: true,
});
```

Tracing must be enabled on the Worker for spans to be recorded:

```jsonc [wrangler.jsonc]
{
  "observability": {
    "traces": {
      "enabled": true
    }
  }
}
```

## Cloudflare Pages

**Preset:** `cloudflare_pages`

:read-more{title="Cloudflare Pages" to="https://pages.cloudflare.com/"}

::note
Integration with this provider is possible with [zero configuration](/deploy#zero-config-providers).
::

::warning
Cloudflare [Workers](#cloudflare-workers) is the new recommended preset for deployments. Consider Cloudflare Pages only if you need Pages-specific features.
::

The following shows an example `nitro.config.ts` file for deploying a Nitro app to Cloudflare Pages.

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
    preset: "cloudflare_pages"
})
```

Nitro automatically generates a `_routes.json` file that controls which routes get served from files and which are served from the Worker script. The auto-generated routes file can be overridden with the config option `cloudflare.pages.routes` ([read more](https://developers.cloudflare.com/pages/platform/functions/routing/#functions-invocation-routes)).

Route rule redirects are also written to a `_redirects` file, which Cloudflare applies to files (requests served by the Worker get redirected by the Nitro runtime instead). A path that a more specific route rule opts out of with `redirect: false` is written as a rewrite to itself before the redirect, so that files under it are served instead of redirected. This needs a rule without a method, in a path that `_redirects` can express: an opt-out with a method (`GET /blog/feed.xml`), a regex param or a single-segment `*` is not written, and the broader redirect still applies to its files.

The runtime does not redirect a request that is already at the target. When a redirect matches all of its own target (`/docs/**` to `/docs/v2/**`, or `/**` to `/maintenance`), the target is written as a rewrite to itself before the redirect, so that its files are served instead of redirected in a loop. This needs a target on the same site that is a plain path, optionally ending with `/**`: a target with params, a target the redirect only partly matches, and a `/**` target are not written.

### Local Preview

You can use [Wrangler](https://github.com/cloudflare/workers-sdk/tree/main/packages/wrangler) to preview your app locally:

:pm-run{script="build"}

:pm-x{command="wrangler pages dev"}

### Manual Deploy

After building your application you can manually deploy it with Wrangler.

First make sure to be logged into your Cloudflare account:

:pm-x{command="wrangler login"}

Then you can deploy the application with:

:pm-x{command="wrangler pages deploy"}


## Deploy within CI/CD using GitHub Actions

Regardless of whether you're using Cloudflare Pages or Cloudflare Workers, you can use the [Wrangler GitHub actions](https://github.com/marketplace/actions/deploy-to-cloudflare-workers-with-wrangler) to deploy your application.

::note
Remember to [instruct Nitro to use the correct preset](/deploy#changing-the-deployment-preset). This is necessary for all presets, including `cloudflare_pages`.
::

## Environment Variables

Nitro allows you to universally access environment variables using `process.env`, `import.meta.env`, or the runtime config.

::note
Make sure to only access environment variables **within the event lifecycle** and not in global contexts, since Cloudflare only makes them available during the request lifecycle and not before.
::

**Example:** If you have set the `SECRET` and `NITRO_HELLO_THERE` environment variables, you can access them in the following ways:

```ts
import { defineHandler } from "nitro";
import { useRuntimeConfig } from "nitro/runtime-config";

console.log(process.env.SECRET) // note that this is in the global scope! so it doesn't actually work and the variable is undefined!

export default defineHandler((event) => {
  // note that all the below are valid ways of accessing the above mentioned variables
  useRuntimeConfig().helloThere
  useRuntimeConfig().secret
  process.env.NITRO_HELLO_THERE
  import.meta.env.SECRET
});
```

### Specify Variables in Development Mode

For development, you can use a `.env` or `.env.local` file to specify environment variables:

```ini
NITRO_HELLO_THERE="captain"
SECRET="top-secret"
```

::note
Make sure you add `.env` and `.env.local` to your `.gitignore` file so that you don't commit them, as they can contain sensitive information.
::

### Specify Variables for local previews

After building, when you try out your project locally with `wrangler dev` or `wrangler pages dev`, specify environment variables in a `.dev.vars` file in the root of your project (as described in the [Pages](https://developers.cloudflare.com/pages/functions/bindings/#interact-with-your-environment-variables-locally) and [Workers](https://developers.cloudflare.com/workers/configuration/environment-variables/#interact-with-environment-variables-locally) documentation).

If you are using a `.env` or `.env.local` file while developing, your `.dev.vars` should be identical to it.

::note
Make sure you add `.dev.vars` to your `.gitignore` file so that you don't commit it, as it can contain sensitive information.
::

### Specify Variables for Production

For production, use the Cloudflare dashboard or the [`wrangler secret`](https://developers.cloudflare.com/workers/wrangler/commands/#secret) command to set environment variables and secrets.

### Specify Variables using `wrangler.toml`/`wrangler.json`

You can specify a custom `wrangler.toml`/`wrangler.json` file and define vars inside.

::warning
This isn't recommended for sensitive data like secrets.
::

**Example:**

::code-group

```ini [wrangler.toml]
# Shared
[vars]
NITRO_HELLO_THERE="general"
SECRET="secret"

# Override values for `--env production` usage
[env.production.vars]
NITRO_HELLO_THERE="captain"
SECRET="top-secret"
```

```json [wrangler.json]
{
  "vars": {
    "NITRO_HELLO_THERE": "general",
    "SECRET": "secret"
  },
  "env": {
    "production": {
      "vars": {
        "NITRO_HELLO_THERE": "captain",
        "SECRET": "top-secret"
      }
    }
  }
}

```

::

## Direct access to Cloudflare bindings

Bindings let you interact with resources from the Cloudflare platform, such as key-value data storage ([KV](https://developers.cloudflare.com/kv/)) and serverless SQL databases ([D1](https://developers.cloudflare.com/d1/)).

::read-more
For more details on bindings and how to use them, refer to the Cloudflare [Pages](https://developers.cloudflare.com/pages/functions/bindings/) and [Workers](https://developers.cloudflare.com/workers/configuration/bindings/#bindings) documentation.
::

::tip
Nitro provides high-level APIs for primitives such as [KV Storage](/docs/storage) and [Database](/docs/database). Prefer them over depending directly on low-level platform APIs, for usage stability.
::

:read-more{title="Database Layer" to="/docs/database"}

:read-more{title="KV Storage" to="/docs/storage"}

You can access bindings from the request event via `event.req.runtime.cloudflare.env`. For example, this is how you can access a D1 binding:

```ts
import { defineHandler } from "nitro";

defineHandler(async (event) => {
  const { env } = event.req.runtime.cloudflare
  const stmt = await env.MY_D1.prepare('SELECT id FROM table')
  const { results } = await stmt.all()
})
```

### Hono bindings (`c.env`)

Nitro calls the [server entry](/docs/server-entry)'s `fetch` with the request only, so a [Hono](https://hono.dev) app exported directly gets an empty `c.env`. Wrap the app to pass the Cloudflare bindings to Hono:

```ts [server.ts]
import { Hono } from "hono";
import type { ServerRequest } from "nitro/types";

const app = new Hono<{ Bindings: Env }>();

app.get("/", async (c) => {
  return c.text((await c.env.MY_KV.get("key")) ?? "Not found");
});

export default {
  fetch: (req: ServerRequest) => app.fetch(req, req.runtime?.cloudflare?.env),
};
```

`Env` is the bindings type generated by `wrangler types`, see [Typing bindings](#typing-bindings).

### Typing bindings

Use [`wrangler types`](https://developers.cloudflare.com/workers/languages/typescript/#generate-types) to generate types for your bindings and the Workers runtime from your Wrangler configuration. It writes a `worker-configuration.d.ts` file declaring a global `Env` interface.

```json [package.json]
{
  "scripts": {
    "postinstall": "wrangler types",
    "typecheck": "wrangler types && tsc --noEmit"
  }
}
```

Include the generated file in your `tsconfig.json`. It also provides the runtime types, so you don't need `@cloudflare/workers-types`. Nitro enables the [`nodejs_compat`](https://developers.cloudflare.com/workers/runtime-apis/nodejs/) flag for you, so also add `@types/node` (with `wrangler`) to your dev dependencies and include `node` for the Node.js APIs:

```json [tsconfig.json]
{
  "compilerOptions": {
    "types": ["./worker-configuration.d.ts", "node"]
  }
}
```

Bindings imported from `cloudflare:workers` are typed automatically:

```ts
import { defineHandler } from "nitro";
import { env } from "cloudflare:workers";

export default defineHandler(async () => {
  return env.MY_KV.get("key");
});
```

To type `event.req.runtime.cloudflare.env` too, augment the `CloudflareEnv` interface of [srvx](https://srvx.h3.dev):

```ts [env.d.ts]
declare module "srvx" {
  interface CloudflareEnv extends Env {}
}

export {};
```

::note
`srvx` must be resolvable from your project for the augmentation to apply. With pnpm, add it to your dev dependencies.
::

To type bindings to your own [Durable Objects](#durable-objects), [Workflows and `WorkerEntrypoint`s](#additional-exports) with their classes, point `main` in your Wrangler configuration to the file that exports them. Nitro still sets `main` to the built entry in the generated config.

```json [wrangler.json]
{
  "main": "./server.ts"
}
```

`wrangler types` then reads the classes from it:

```ts [worker-configuration.d.ts]
interface Env {
  COUNTER: DurableObjectNamespace<import("./server").Counter>;
  MY_WORKFLOW: Workflow<Parameters<import("./server").MyWorkflow["run"]>[0]["payload"]>;
  API: Service<typeof import("./server").Api>;
}
```

::tip
Run `wrangler types` again after changing your Wrangler configuration, or use `wrangler types --check` in CI to catch outdated types.
::

### Access to the bindings in local dev

In development mode, Nitro emulates the Cloudflare environment using [Miniflare](https://miniflare.dev/) (the same [`workerd`](https://github.com/cloudflare/workerd) runtime used by Wrangler and Cloudflare Workers in production). This means bindings are available natively from the request event, with no separate proxy required.

The [`miniflare`](https://www.npmjs.com/package/miniflare) package is owned by your project: Nitro resolves it from your `node_modules` and offers to install it on first use.

To access bindings in dev mode, first define them. You can do this in a `wrangler.jsonc`/`wrangler.json`/`wrangler.toml` file (reading `wrangler.jsonc`, `wrangler.toml` and `.dev.vars` requires the `wrangler` package to be installed):

::code-group

```ini [wrangler.toml]
[vars]
MY_VARIABLE="my-value"

[[kv_namespaces]]
binding = "MY_KV"
id = "xxx"
```

```json [wrangler.json]
{
  "vars": {
    "MY_VARIABLE": "my-value",
  },
  "kv_namespaces": [
    {
      "binding": "MY_KV",
      "id": "xxx"
    }
  ]
}
```

::

Alternatively, you can define bindings inline in your `nitro.config.ts` using the `cloudflare.wrangler` option (it accepts the same shape as `wrangler.json`):

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  preset: "cloudflare_module",
  cloudflare: {
    wrangler: {
      vars: {
        MY_VARIABLE: "my-value",
      },
      kv_namespaces: [{ binding: "MY_KV", id: "xxx" }],
    },
  },
})
```

From now on, when running

:pm-run{script="dev"}

you can access `MY_VARIABLE` and `MY_KV` from the request event as illustrated above.

A few things differ from `wrangler dev`:

- Local data of the bindings (KV, D1, R2, ...) is persisted in `.wrangler/state/v3`, shared with `wrangler dev`.
- The newest compatibility date supported by the installed `miniflare` is used, regardless of `compatibility_date`.
- Static assets are served by Nitro. Local Durable Objects, Workflows and `WorkerEntrypoint`s exported from [`server.ts`](#durable-objects) are available; bindings to other workers (`services`, `tail_consumers`, external Durable Objects and Workflows) and queue consumers are not available. Use [`cloudflare.miniflareOptions`](#miniflare-options) to set them up.
- When `cloudflare.wrangler` is set, it is merged with the nearest Wrangler config file.

#### Miniflare options

Use the `cloudflare.miniflareOptions` option to pass [Miniflare options](https://github.com/cloudflare/workers-sdk/tree/main/packages/miniflare#readme) to the dev server. They take precedence over the Wrangler config, and are not used in production.

For example, to use a Durable Object of another Worker that runs with `wrangler dev`, share a dev registry directory between them:

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  preset: "cloudflare_module",
  cloudflare: {
    miniflareOptions: {
      unsafeDevRegistryPath: ".wrangler/registry",
      durableObjects: {
        ROOM: { className: "RoomObject", scriptName: "realtime-worker" },
      },
    },
  },
})
```

Then start the other Worker with the `WRANGLER_REGISTRY_PATH` environment variable set to the absolute path of the same directory. Without `unsafeDevRegistryPath`, the dev server fails to start, as it cannot find the other Worker.

#### Wrangler environments

If you have multiple Wrangler environments, you can specify which one to use during local dev emulation with the `cloudflare.wranglerEnv` option:

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  preset: 'cloudflare_module',
  cloudflare: {
    wranglerEnv: 'preview'
  }
})
```
