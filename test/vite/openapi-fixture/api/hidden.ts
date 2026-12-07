import { defineRouteMeta } from "nitro";

defineRouteMeta({
  openAPIEnabled: false,
});

export default () => ({ status: "OK" });
