---
seo:
  title: One Standard Server for Everything You Build
  description: One standard server for APIs, full-stack apps and agentic workflows. Bring any framework and deploy the same codebase to Node.js, Bun, Deno, edge or serverless.
---

::page-hero{orientation="horizontal"}

:hero-cubes

#headline
:release-link{to="/blog/v3" label="Nitro v3 is stable"}

#title
Standard [Server]{.text-brand}

#description
From APIs to full-stack apps to agentic workflows.

Build on web standards with any framework, and deploy the same codebase anywhere.

#links
:app-hero-links
::

::stat-strip
---
# `animateFrom` is only where each counter starts spinning. It is a visual
# effect with no meaning, never a real measurement.
stats:
  - value: "~150 ms"
    label: Minimal build
    animateFrom: 900
  - value: "< 50 ms"
    label: Route reload
    animateFrom: 350
  - value: "4.6 kB"
    label: Gzipped server
    animateFrom: 100
  - value: "25+"
    label: Deploy targets
    animateFrom: 0
---
::

::feature-section
---
eyebrow: Server entry
link: /docs/server-entry
link-label: Server entry docs
---
#title
Bring your own framework

#description
Any framework that speaks the Web `fetch(request): Response` interface can be your server entry. Export it from `server.ts` and it runs for every request before routes are matched. Node-style `(req, res)` frameworks work too: name the file `server.node.ts` and Nitro adapts it.

#visual
  :::tabs
    ::::tab{label="Fetch" icon="i-lucide-globe"}
    ```ts [server.ts]
    import { defineServerEntry } from "nitro";

    export default defineServerEntry({
      fetch(req) {
        return new Response("Hello from Nitro!");
      },
    });
    ```
    ::::

    ::::tab{label="H3" icon="i-unjs-h3"}
    ```ts [server.ts]
    import { H3 } from "h3";

    const app = new H3();

    app.get("/", () => "⚡️ Hello from H3!");

    export default app;
    ```
    ::::

    ::::tab{label="Hono" icon="i-logos-hono"}
    ```ts [server.ts]
    import { Hono } from "hono";

    const app = new Hono();

    app.get("/", (c) => c.text("🔥 Hello from Hono!"));

    export default app;
    ```
    ::::

    ::::tab{label="Elysia" icon="i-skill-icons-elysia-dark"}
    ```ts [server.ts]
    import { Elysia } from "elysia";

    const app = new Elysia();

    app.get("/", () => "🦊 Hello from Elysia!");

    export default app.compile();
    ```
    ::::

    ::::tab{label="Express" icon="i-simple-icons-express"}
    ```ts [server.node.ts]
    import Express from "express";

    const app = Express();

    app.use("/", (_req, res) => {
      res.send("Hello from Express with Nitro!");
    });

    export default app;
    ```
    ::::
  :::
::

::feature-section
---
eyebrow: Full-stack
reverse: true
link: /docs/vite
link-label: Vite docs
points:
  - API routes and server rendering next to your frontend
  - One dev server and one production build
  - Works with React, Vue, Solid, TanStack Start and more
---
#title
Your frontend, with a server

#description
Add the `nitro/vite` plugin to the Vite app you already have. Your frontend and server share the same project, and deploy together. Prefer Rsbuild? There is a [plugin](/docs/rsbuild) for that too.

#visual
  :::code-group
    ```ts [vite.config.ts]
    import { defineConfig } from "vite";
    import react from "@vitejs/plugin-react";
    import { nitro } from "nitro/vite";

    export default defineConfig({
      plugins: [react(), nitro({ serverDir: "./server" })],
    });
    ```

    ```ts [server/api/hello.ts]
    import { defineHandler } from "nitro";

    export default defineHandler(() => {
      return { message: "Hello from the API!" };
    });
    ```
  :::
::

::feature-section
---
eyebrow: Routing
link: /docs/routing
link-label: Routing docs
points:
  - Routes are compiled into the server at build time
  - Dynamic params, wildcards and per-method files
  - Route rules add caching, redirects, proxies and headers by pattern
---
#title
Files in, Routes out

#description
Filesystem routing is optional. Set `serverDir`, drop a file in `routes/` and it becomes a route. Append the HTTP method to the filename to scope it, nest folders for path params, and wrap a folder in parentheses to group routes without touching the URL.

#visual
  :::route-map
  ---
  dir: server/routes/
  routes:
    - file: hello.get.ts
      method: GET
      route: /hello
    - file: hello.post.ts
      method: POST
      route: /hello
    - file: api/test.ts
      route: /api/test
    - file: api/[org]/[repo].ts
      route: /api/:org/:repo
    - file: (admin)/users.ts
      route: /users
  ---
  :::
::

::feature-section
---
eyebrow: Development
reverse: true
link: /docs/cli
link-label: CLI docs
points:
  - Route changes reload in milliseconds
  - Agents can request any route without starting a server
  - Run from source with no build step (experimental)
---
#title
Edit, reload, done

#description
The dev server starts fast and picks up route changes almost instantly. Use `nitro fetch` to call a route straight from the terminal, or `nitro serve` to run your sources without a builder.

#visual
  ```sh [Terminal]
  # Start the dev server
  npx nitro dev

  # Request a route, with or without a running server
  npx nitro fetch /api/hello

  # Run from source, without a build step
  npx nitro serve
  ```
::

::feature-section
---
eyebrow: Deploy
link: /deploy
link-label: All deploy targets
points:
  - Providers are auto-detected in CI, with no adapter to install
  - Switch targets with a single preset option
  - Compatibility dates keep provider behavior stable over time
---
#title
One codebase, every platform

#description
The same server builds for Node.js, Deno, Bun, edge workers and serverless functions. Nitro emits the output format each host expects, so you can switch hosts without rewriting your server.

#visual
  :::deploy-grid
  ---
  more: 25+ targets
  moreTo: /deploy
  targets:
    - name: Node.js
      icon: i-simple-icons-nodedotjs
      to: /deploy/runtimes/node
    - name: Deno
      icon: i-simple-icons-deno
      to: /deploy/runtimes/deno
    - name: Bun
      icon: i-simple-icons-bun
      to: /deploy/runtimes/bun
    - name: Cloudflare
      icon: i-simple-icons-cloudflare
      to: /deploy/providers/cloudflare
    - name: Vercel
      icon: i-simple-icons-vercel
      to: /deploy/providers/vercel
    - name: Netlify
      icon: i-simple-icons-netlify
      to: /deploy/providers/netlify
    - name: AWS Lambda
      icon: i-simple-icons-awslambda
      to: /deploy/providers/aws
    - name: Azure
      icon: i-simple-icons-microsoftazure
      to: /deploy/providers/azure
    - name: Firebase
      icon: i-simple-icons-firebase
      to: /deploy/providers/firebase
    - name: DigitalOcean
      icon: i-simple-icons-digitalocean
      to: /deploy/providers/digitalocean
    - name: Render
      icon: i-simple-icons-render
      to: /deploy/providers/render
  ---
  :::
::

::feature-section
---
eyebrow: Output
reverse: true
link: /docs/quick-start
link-label: Build your first server
---
#title
Small enough to read

#description
A production build of a minimal Nitro server is three files with nothing to install alongside them. Dependencies are bundled and tree-shaken, so what you deploy is the code you wrote plus the little that runs it.

#visual
  :::bar-chart
  ---
  title: Production server code
  unit: 0.1
  unitLabel: 1 square = 100 B
  data:
    - label: Unminified
      value: 20.8
      display: 20.8 kB
    - label: Minified
      value: 11
      display: 11 kB
    - label: Minified + gzipped
      value: 4.6
      display: 4.6 kB
      highlight: true
  ---
  :::
::

::feature-section
---
eyebrow: Cache
link: /docs/cache
link-label: Caching docs
points:
  - Stale-while-revalidate responses by default
  - ETag, last-modified and 304 handling out of the box
  - Concurrent requests for one key share a single invocation
---
#title
Caching that follows your storage

#description
Wrap a handler or any async function and Nitro caches its result on the same storage layer your app already uses: memory by default, then Redis, Cloudflare KV, Vercel Blob or the filesystem when you configure it. Same code, different backend.

#visual
  ```ts [server/routes/stars.ts]
  import { defineCachedHandler } from "nitro/cache";

  export default defineCachedHandler(
    async () => {
      const res = await fetch("https://api.github.com/repos/nitrojs/nitro");
      const { stargazers_count } = await res.json();
      return { stars: stargazers_count };
    },
    { maxAge: 60 * 60 }
  );
  ```
::

::feature-grid
---
eyebrow: Included
title: Everything a server needs
description: The pieces most apps reach for ship with Nitro, with the same API across deployment targets. Only what you use goes into the bundle.
features:
  - title: KV Storage
    description: One key-value API over the filesystem, Redis, Cloudflare KV and more.
    icon: key
    to: /docs/storage
  - title: Database
    description: SQL layer powered by db0, preconfigured with SQLite.
    icon: db
    badge: Experimental
    to: /docs/database
  - title: Tasks
    description: One-off runtime operations, run from the CLI or on a cron schedule.
    icon: check
    badge: Experimental
    to: /docs/tasks
  - title: WebSockets
    description: Cross-runtime WebSocket support built on crossws.
    icon: ws
    to: /docs/websocket
  - title: Plugins
    description: Hook into the server lifecycle from the plugins/ directory.
    icon: plug
    to: /docs/plugins
  - title: OpenAPI
    description: A spec generated from your handlers, served through Scalar or Swagger UI.
    icon: file
    badge: Experimental
    to: /docs/openapi
  - title: Assets
    description: Public files served directly, server assets readable at runtime.
    icon: image
    to: /docs/assets
  - title: Renderer
    description: A catch-all handler for unmatched routes, for SSR, SPA shells or plain HTML.
    icon: html
    to: /docs/renderer
  - title: Tracing
    description: Events for requests, middleware, storage and database calls, viewable in your terminal.
    icon: pulse
    badge: Experimental
    to: /config/features#tracinglogger
---
::

::call-to-action{command="nitro@latest create"}
#title
Start with one command

#description
Scaffold a project, or add the Vite plugin to the app you already have.

#actions
:app-hero-links{center}
::

::sponsors
