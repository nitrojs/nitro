import { defineHandler, getRouteMeta } from "nitro/h3";

export default defineHandler((event) => {
  return { meta: getRouteMeta(event) ?? null };
});
