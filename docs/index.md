---
seo:
  title: One server, any host
  description: Nitro adds API routes to your Vite app, or runs as a server of its own. One build turns the same code into what Node.js, Bun, Deno, Cloudflare, Vercel and other targets expect.
---

::rack-hero
#title
One server, any host.

#description
Nitro adds API routes to your Vite app, or runs as a server of its own. One build turns the same code into what Node.js, Bun, Deno, Cloudflare, Vercel and 23 other targets expect.

#hello
```ts [server/api/hello.get.ts]
import { defineHandler } from "nitro";

export default defineHandler(() => {
  return { message: "Hello from the API!" };
});
```

#name
```ts [server/api/hello/[name\].get.ts]
import { defineHandler } from "nitro";

export default defineHandler((event) => {
  const { name } = event.context.params!;
  return { message: `Hello ${name}!` };
});
```

#order
```ts [server/api/orders.post.ts]
import { defineHandler } from "nitro";

export default defineHandler(async (event) => {
  const order = await event.req.json();
  return { received: order };
});
```

#time
```ts [server/routes/time.get.ts]
import { defineCachedHandler } from "nitro/cache";

export default defineCachedHandler(
  () => ({ time: new Date().toISOString() }),
  { maxAge: 60 },
);
```
::

::rack-section
#title
Name the file, get the route

#default
  :::rack-routes
  :::

Routes are compiled at build time and each loads on its first request. [Routing docs](/docs/routing)
::

::rack-section{tone="night"}
#title
Slot in what you need

#description
What you don’t use stays out of the build. The figures are real Node.js builds of a one-route server, measured for every combination. A minimal web standard build is 4.5 kB once minified and gzipped.

#default
  :::rack-bays
  #cache
  ```ts [server/routes/stars.get.ts]
  import { defineCachedHandler } from "nitro/cache";

  export default defineCachedHandler(
    async () => {
      const res = await fetch("https://api.github.com/repos/nitrojs/nitro");
      const { stargazers_count } = await res.json();
      return { stars: stargazers_count };
    },
    { maxAge: 60 * 60 },
  );
  ```

  #storage
  ```ts [server/routes/visits.get.ts]
  import { defineHandler } from "nitro";
  import { useKV } from "nitro/kv";

  export default defineHandler(async () => {
    const kv = useKV();
    const visits = (await kv.getItem<number>("visits")) ?? 0;
    await kv.setItem("visits", visits + 1);
    return { visits: visits + 1 };
  });
  ```

  #database
  ```ts [server/routes/users.get.ts]
  import { defineHandler } from "nitro";
  import { useDatabase } from "nitro/database";

  export default defineHandler(async () => {
    const db = useDatabase();
    const { rows } = await db.sql`SELECT * FROM users`;
    return rows;
  });
  ```

  #websocket
  ```ts [server/routes/chat.ws.ts]
  import { defineWebSocketHandler } from "nitro";

  export default defineWebSocketHandler({
    message(peer, message) {
      peer.send(message.text());
    },
  });
  ```

  #tasks
  ```ts [server/tasks/cleanup.ts]
  import { defineTask } from "nitro/task";

  export default defineTask({
    meta: { name: "cleanup" },
    run() {
      return { result: "ok" };
    },
  });
  ```
  :::
::

::rack-section{tone="grey" layout="side"}
#title
Keep your framework

#description
Export the app you already have from one file. Your routes are matched first and the framework answers the rest.

#default
  :::tabs
    ::::tab{label="H3"}
    ```ts [server.ts]
    import { H3 } from "h3";

    const app = new H3();

    app.get("/", () => "Hello from H3!");

    export default app;
    ```

    Nitro’s own HTTP layer is built on H3, so nothing is converted. [All examples](/examples)
    ::::

    ::::tab{label="Hono"}
    ```ts [server.ts]
    import { Hono } from "hono";

    const app = new Hono();

    app.get("/", (c) => c.text("Hello from Hono!"));

    export default app;
    ```

    Any framework with a web standard fetch method works as it is. [Hono example](/examples/hono)
    ::::

    ::::tab{label="Elysia"}
    ```ts [server.ts]
    import { Elysia } from "elysia";

    const app = new Elysia();

    app.get("/", () => "Hello from Elysia!");

    export default app.compile();
    ```

    Export the compiled app and Nitro calls its fetch method. [Elysia example](/examples/elysia)
    ::::

    ::::tab{label="Express"}
    ```ts [server.node.ts]
    import Express from "express";

    const app = Express();

    app.use("/", (_req, res) => {
      res.send("Hello from Express with Nitro!");
    });

    export default app;
    ```

    Name the file `server.node.ts` and Nitro adapts the req and res style for you. [Express example](/examples/express)
    ::::

    ::::tab{label="Fastify"}
    ```ts [server.node.ts]
    import Fastify from "fastify";

    const app = Fastify();

    app.get("/", () => "Hello, Fastify with Nitro!");

    await app.ready();

    export default app.routing;
    ```

    Name the file `server.node.ts` and export the routing function. [Fastify example](/examples/fastify)
    ::::
  :::
::

::rack-section{tone="blue"}
#title
Move without rewriting

#description
Eight hosts are recognised when they build your project. For the others you set one word, the preset. Your routes don’t change. [See what each host gets](/hosts)

#default
  :::rack-field
  :::
::

::rack-section
#title
Six packages, not 338

#description
Each plate is one package that a fresh install brings along. Builders and drivers now arrive only when your project uses them.

#default
  :::rack-weights
  ---
  installs:
    - name: nitropack 2
      packages: 338
      size: 69 MB
      files: "7,102"
      columns: 26
    - name: nitro 3 beta
      packages: 20
      size: 26 MB
      files: "1,418"
      columns: 10
    - name: nitro 3 release candidate
      packages: 6
      size: 4.7 MB
      files: "558"
      columns: 6
  ---
  :::

Measured with a fresh npm i on linux-x64. [Read the release post](/blog/v3-rc)
::

::rack-section{tone="grey"}
#title
One command per job

#default
  :::rack-commands
  ---
  commands:
    - run: npx nitro create
      does: Set up a project from a template
    - run: npx nitro dev
      does: Work with reload on every change
    - run: npx nitro build
      does: Bundle the server for its host
    - run: npx nitro preview
      does: Try the finished build on your machine
    - run: npx nitro deploy
      does: Build and send it to the host
    - run: npx nitro serve
      does: Run the sources in production, with no build (experimental)
    - run: npx nitro fetch /api/hello
      does: Send one request, print the answer, exit
  ---
  :::

Also in the box: [page rendering](/docs/renderer), [prerendering](/docs/prerendering), [static assets](/docs/assets), [route rules](/docs/routing), [plugins](/docs/plugins), [OpenAPI](/docs/openapi) (experimental), [Vitest](/docs/testing), [TypeScript](/docs/typescript) and [complete examples](/examples).
::

::rack-section{layout="side"}
#title
Before you install

#default
  :::rack-question{title="Is version 3 ready to use?" open="true"}
  It is a release candidate with a stable API. Version 2 is still the stable release and still gets security fixes. The [migration guide](/docs/migration) covers the move.
  :::

  :::rack-question{title="Do I need Vite?"}
  No. Nitro works as a [Vite plugin](/docs/vite) or an experimental [Rsbuild plugin](/docs/rsbuild), and it also works alone with its own commands.
  :::

  :::rack-question{title="Does everything work on every host?"}
  Routes, cache and storage use the same API everywhere. WebSockets and scheduled tasks depend on the host; the [hosts page](/hosts) says where the docs list them.
  :::

  :::rack-question{title="Who builds on it?"}
  Nuxt, SolidStart and TanStack Start can all run on Nitro.
  :::

  :::rack-question{title="What does it cost?"}
  Nothing. Nitro is open source under the MIT licence.
  :::
::

::sponsors
::

::rack-end
#title
Start with one file

#description
The command asks for a template and sets up the project.
::
