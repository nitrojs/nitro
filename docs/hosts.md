---
navigation: false
seo:
  title: Where will it run?
  description: What a Nitro build makes for each of 28 hosts and runtimes, with its size, its files and the command that builds it.
---

# Hosts

::rack-host-picker
#title
Where will it run?

#description
Nitro is free and has no hosting of its own, so the only bill is your host’s. Press a port to see what the build makes for it.
::

::rack-section
#title
Same app, different weight

#description
One sample app with four routes, built for each host with nitro 3.0.261221-rc on 22 December 2026. Sizes are gzipped and not minified.

#default
  :::rack-host-sizes
  :::

Azure’s build reports 316 kB before compression and no gzip figure. GitHub Pages and GitLab Pages serve prerendered files, so they get no server.
::

::rack-section{tone="grey"}
#title
What depends on the host

#default
| Host | WebSockets | Scheduled tasks | Set the preset? |
| --- | --- | --- | --- |
| Node.js, Bun, Deno | Yes | Yes, inside the server | For Bun and Deno |
| Cloudflare | Yes. Shared channels need a Durable Object | Yes, as Cron Triggers | No, recognised |
| Vercel | Yes | Yes, as Vercel Cron Jobs | No, recognised |
| Other hosts | See the host’s page | Not listed yet | Six more are recognised |

Scheduled tasks are experimental. On a host outside this table, an outside scheduler can call a task through a route. [WebSocket docs](/docs/websocket), [tasks docs](/docs/tasks)
::

::rack-section{tone="night" layout="side"}
#title
Hosts change, your build holds

#description
Hosts update how they run code. The date in your config keeps the behaviour you started with until you move it forward yourself.

#default
```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  compatibilityDate: "2026-12-22",
});
```
::

::rack-section{layout="side"}
#title
Choosing a host

#default
  :::rack-question{title="What happens if I set nothing?" open="true"}
  Eight hosts are detected when they build your project. Anywhere else you get a Node.js server, which starts with `node .output/server/index.mjs`.
  :::

  :::rack-question{title="My host isn’t here. Can I still use it?"}
  If it runs Node.js, Bun or Deno, use that build. The [web standard build](/deploy/runtimes/standard) gives you a plain fetch handler for other runtimes.
  :::

  :::rack-question{title="Do I upload node_modules?"}
  No. The build bundles the packages your server uses, so you deploy the output folder alone.
  :::

  :::rack-question{title="Can I try the build first?"}
  Yes. `nitro preview` serves the finished build on your machine.
  :::
::

::rack-end{tone="blue"}
#title
Build it once

#description
Start on your machine and choose the host later.
::
