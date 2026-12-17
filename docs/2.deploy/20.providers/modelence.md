# Modelence

> Deploy Nitro apps to [Modelence](https://modelence.com).

**Preset:** `modelence`

:read-more{title="modelence.com" to="https://modelence.com"}

## Project setup

Add a `modelence.config.json` file at the root of your project. The build runs with the `modelence` preset and the start command runs the built server:

```json [modelence.config.json]
{
  "$schema": "https://cloud.modelence.com/schema/modelence.config.json?version=1",
  "resources": {
    "web": {
      "type": "service",
      "image": "node-22-slim",
      "build": { "commands": ["npm ci", "NITRO_PRESET=modelence npm run build"] },
      "start": { "commands": ["node .output/server/index.mjs"] }
    }
  }
}
```

If you use pnpm or Yarn, replace `npm ci` with `corepack enable && pnpm install --frozen-lockfile` or `corepack enable && yarn install --frozen-lockfile`, and `npm run build` with `pnpm build` or `yarn build`.

## Deploy

From the root of your project, run:

:pm-x{command="modelence@latest deploy"}

The command opens the browser, where you sign in and pick or create the application. Then it uploads your project and follows the build until the app is live.
