# Dockhold

> Deploy Nitro apps to Dockhold from a Dockerfile.

**Preset:** `node_server`

:read-more{title="Dockhold" to="https://dockhold.eu/docs/concepts/dockerfiles"}

## Set up Dockerfile

Dockhold builds and runs your application from a `Dockerfile` and routes traffic to the port exposed via `PORT` on `0.0.0.0`.

```dockerfile [Dockerfile]
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/.output ./.output
ENV NITRO_HOST=0.0.0.0
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
```

## Deploy

1. Push your repository with the `Dockerfile` above to GitHub.
2. Create a new app in [Dockhold](https://dockhold.eu) and connect the repository.
3. Dockhold injects `PORT` at runtime, which Nitro's `node_server` preset reads automatically.
