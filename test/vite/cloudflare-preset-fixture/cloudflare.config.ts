// Registry images are written as-is (no Docker build)
const container = { name: "app-container", image: { reference: "docker.io/library/nginx:1.27" } };

export default ({ mode }: { mode?: string }) => ({
  accountId: "0123456789abcdef0123456789abcdef",
  worker: {
    name: `app-${mode}`,
    compatibilityDate: "2025-01-01",
    exports: { AppContainer: { type: "durable-object", storage: "sqlite", container } },
  },
  containers: [container],
});
