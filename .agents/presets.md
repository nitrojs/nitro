# Nitro Presets Reference

## All Presets

### Core
- `_nitro/` — Internal presets (dev, prerender, worker modes)
- `_static/` — Internal static / prerender-only output
- `standard/` — Framework-agnostic standard server
- `node/` — Node.js (server, middleware, cluster)
- `bun/` — Bun runtime

### Cloud Providers
- `aws-lambda/` — AWS Lambda
- `aws-amplify/` — AWS Amplify
- `azure/` — Azure Static Web Apps
- `cloudflare/` — Cloudflare Pages/Workers
- `deno/` — Deno server (also used for Deno Deploy)
- `digitalocean/` — DigitalOcean App Platform
- `edgeone/` — Tencent EdgeOne
- `firebase/` — Firebase Hosting
- `genezio/` — Genezio
- `heroku/` — Heroku
- `koyeb/` — Koyeb
- `modelence/` — Modelence
- `netlify/` — Netlify Functions/Edge
- `render.com/` — Render
- `stormkit/` — Stormkit
- `vercel/` — Vercel Functions/Edge
- `zeabur/` — Zeabur
- `zephyr/` — Zephyr
- `zerops/` — Zerops
- `alwaysdata/`
- `cleavr/`
- `flightcontrol/`
- `iis/`
- `upsun/`

## Preset Structure

```
presets/<name>/
├── preset.ts        # defineNitroPreset() — config overrides, hooks
├── runtime/         # Runtime entry points (bundled into output)
│   └── <name>.ts    # Platform-specific request handler
├── types.ts         # TypeScript types (optional)
├── utils.ts         # Build-time utilities (optional)
└── unenv/           # Environment polyfill overrides (optional)
    ├── preset.ts
    └── node-compat.ts
```

Larger presets split build-time code into focused modules instead of one `utils.ts`. In `vercel/`,
`build-output.ts` writes `.vercel/output`, and `build-config.ts` composes the ordered `config.json`
routes from the builders in `routes.ts` (order is semantic on Vercel: the first match wins).

## Creating a Preset

Use `defineNitroPreset()` from `src/presets/_utils/preset.ts`:

```ts
import { defineNitroPreset } from "../_utils/preset.ts";

export default defineNitroPreset({
  // Preset metadata
  entry: "./runtime/<name>.ts",
  // NitroConfig overrides
  node: false,
  // Hooks
  hooks: {
    "build:before": async (nitro) => { /* ... */ },
  },
});
```

## Preset Resolution (`presets/_resolve.ts`)

`resolvePreset(name, opts)` considers:
- Preset name aliases
- Dev vs production mode
- Compatibility dates
- Static hosting detection
- Generated mappings in `_all.gen.ts` and `_types.gen.ts`
