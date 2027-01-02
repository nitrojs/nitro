# Fly.io

> Deploy Nitro apps to Fly.io.

**Preset:** `node_server`

:read-more{title="fly.io" to="https://fly.io"}

## Set up application

1. [Install the Fly CLI](https://docs.fly.io/flyctl/install) and log in:

   ```bash
   fly auth login
   ```

1. Create a `.dockerignore` file in the root of your project:

   ```txt [.dockerignore]
   node_modules
   .nitro
   .output
   .git
   .env*
   ```

1. Create a `Dockerfile` in the root of your project:

   ```dockerfile [Dockerfile]
   FROM node:24-alpine AS build
   WORKDIR /app
   COPY package.json package-lock.json ./
   RUN npm ci
   COPY . .
   RUN npm run build

   FROM node:24-alpine
   WORKDIR /app
   COPY --from=build /app/.output ./.output
   EXPOSE 3000
   CMD ["node", ".output/server/index.mjs"]
   ```

   This uses npm. For pnpm, yarn or bun, change the lockfile and the install and build commands.

1. Launch the app:

   ```bash
   fly launch
   ```

   This creates a `fly.toml` file and deploys your app. The port is read from `EXPOSE` in the `Dockerfile`.

   If you use [scheduled tasks](#scheduled-tasks), follow those steps instead.

To deploy changes, run `fly deploy`.

## Environment variables

Add non-sensitive values to the `[env]` section of `fly.toml`. Use secrets for everything else:

```bash
fly secrets set MY_SECRET=value
```

## Scheduled tasks

By default, `fly launch` starts two machines and stops them when there is no traffic. [Scheduled tasks](/docs/tasks#scheduled-tasks) need exactly one machine that stays on, or they can be missed or run twice.

1. Create the app without deploying it:

   ```bash
   fly launch --no-deploy
   ```

1. Set `min_machines_running` to `1` in `fly.toml`:

   ```toml [fly.toml]
   [http_service]
     min_machines_running = 1
   ```

1. Deploy one machine:

   ```bash
   fly deploy --ha=false
   ```

If your app is already deployed, set `min_machines_running`, then run `fly scale count 1` and `fly deploy`.
