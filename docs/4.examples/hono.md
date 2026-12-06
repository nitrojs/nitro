---
navigation:
  category: backend frameworks
icon: i-logos-hono
---

# Hono

> Integrate Hono with Nitro using the server entry.

<!-- automd:ui-code-tree src="../../examples/hono" default="server.ts" ignore="README.md,GUIDE.md" expandAll -->

::code-tree{defaultValue="server.ts" expandAll}

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({});
```

```json [package.json]
{
  "type": "module",
  "scripts": {
    "build": "nitro build",
    "dev": "nitro dev"
  },
  "devDependencies": {
    "hono": "^4.13.17",
    "nitro": "latest",
    "rolldown": "latest"
  }
}
```

```ts [server.ts]
import { Hono } from "hono";

const app = new Hono();

app.get("/", (c) => {
  return c.text("Hello, Hono with Nitro!");
});

export default app;
```

```json [tsconfig.json]
{
  "extends": "nitro/tsconfig"
}
```

```ts [vite.config.ts]
import { defineConfig } from "vite";
import { nitro } from "nitro/vite";

export default defineConfig({ plugins: [nitro()] });
```

::

<!-- /automd -->

<!-- automd:file src="../../examples/hono/README.md" -->

## Server Entry

```ts [server.ts]
import { Hono } from "hono";

const app = new Hono();

app.get("/", (c) => {
  return c.text("Hello, Hono with Nitro!");
});

export default app;
```

Nitro auto-detects `server.ts` in your project root and uses it as the server entry. The Hono app handles all incoming requests, giving you full control over routing and middleware.

Hono is cross-runtime compatible, so this server entry works across all Nitro deployment targets including Node.js, Deno, Bun, and Cloudflare Workers.

## Hono bindings (`c.env`)

Nitro calls the server entry's `fetch` with the request only, so Hono's second `fetch` argument (bindings, exposed as `c.env`) is not populated when you export the app directly. Wrap the app to pass the runtime data Nitro attaches to the request (such as `req.ip` and `req.runtime`) as bindings:

```ts [server.ts]
import { Hono } from "hono";
import type { ServerRequest } from "nitro/types";

type Bindings = Pick<ServerRequest, "ip" | "runtime">;

const app = new Hono<{ Bindings: Bindings }>();

app.get("/", (c) => {
  return c.text(`Hello from ${c.env.ip ?? "unknown"}!`);
});

export default {
  fetch: (req: ServerRequest) => app.fetch(req, { ip: req.ip, runtime: req.runtime }),
};
```

Note that helpers from a runtime-specific Hono server adapter (for example `getConnInfo` from `@hono/node-server`) do not work here, since the app is served by Nitro, not by that adapter. Use the bindings above instead.

<!-- /automd -->

## Learn More

- [Server Entry](/docs/server-entry)
- [Hono Documentation](https://hono.dev/)
