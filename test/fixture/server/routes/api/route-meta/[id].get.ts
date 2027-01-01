import { defineRouteMeta } from "nitro";
import { defineHandler, getRouteMeta } from "nitro/h3";

defineRouteMeta({
  public: true,
  custom: {
    nested: { answer: 42 },
    list: ["read", { enabled: true }],
    nullable: null,
  },
});

export default defineHandler((event) => {
  return { meta: getRouteMeta(event) ?? null };
});
