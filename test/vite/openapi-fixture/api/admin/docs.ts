import { defineRouteMeta } from "nitro";

defineRouteMeta({
  openAPIEnabled: true,
});

export default () => ({ status: "OK" });
