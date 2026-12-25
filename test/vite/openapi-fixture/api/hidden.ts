import { defineRouteMeta } from "nitro";

defineRouteMeta({
  openAPIEnabled: false,
  openAPI: {
    $global: {
      components: {
        schemas: {
          Shared: { type: "object" },
        },
      },
    },
  },
});

export default () => ({ status: "OK" });
