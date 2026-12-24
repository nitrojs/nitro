# Nitro

> [!NOTE]
> Nitro v3 is stable! Read the [release post](https://nitro.build/blog/v3) and the [migration guide](https://nitro.build/docs/migration).
> Looking for v2? See [nitrojs/nitro-v2](https://github.com/nitrojs/nitro-v2).

**Nitro** is one standard server for APIs, full-stack apps and agentic workflows.
Bring any framework, add it to your Vite app or use it on its own, and deploy **anywhere**.

## Getting Started

Create a new project:

```sh
npx nitro@latest create
```

Or start from scratch with a single file. Install `nitro`:

```sh
npm install nitro
```

Create a `server.ts`:

```ts
import { defineServerEntry } from "nitro";

export default defineServerEntry({
  fetch(request) {
    return new Response("Hello from Nitro!");
  },
});
```

Then start the development server:

```sh
npx nitro dev
```

When you are ready to deploy, run `npx nitro build`. The output works on Node.js by default, and [deployment presets](https://nitro.build/deploy) cover Bun, Deno, Cloudflare, Vercel, Netlify, AWS and more.

Already have a Vite app? [Add Nitro as a plugin](https://nitro.build/docs/vite#add-to-a-vite-project).

## Learn More

- [Documentation](https://nitro.build/docs)
- [Examples](https://nitro.build/examples)
- [Deploy](https://nitro.build/deploy)
- [Discord](https://discord.nitro.build)

## Contributing

Check out the [Contribution Guide](./CONTRIBUTING.md) to get started.

## License

Released under the [MIT License](LICENSE).
