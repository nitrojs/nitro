import { expectTypeOf } from "vitest";
import { defineRouteMeta } from "nitro";
import { getRouteMeta, type H3Event } from "nitro/h3";
import type { NitroRouteMeta } from "nitro/types";

declare module "nitro/types" {
  interface NitroRouteMeta {
    public?: boolean;
    custom?: {
      nested: { answer: number };
      list: (string | { enabled: boolean })[];
      nullable: null;
    };
  }
}

const meta = defineRouteMeta({
  public: true,
  custom: {
    nested: { answer: 42 },
    list: ["read", { enabled: true }],
    nullable: null,
  },
  unregistered: { arbitrary: ["values", 1, false, null] },
});

expectTypeOf(meta).toEqualTypeOf<NitroRouteMeta>();
expectTypeOf(meta.public).toEqualTypeOf<boolean | undefined>();
expectTypeOf(meta.custom?.nested.answer).toEqualTypeOf<number | undefined>();
expectTypeOf(meta.unregistered).toEqualTypeOf<unknown>();

declare const event: H3Event;
const eventMeta = getRouteMeta(event);
expectTypeOf(eventMeta).toEqualTypeOf<NitroRouteMeta | undefined>();
expectTypeOf(eventMeta?.public).toEqualTypeOf<boolean | undefined>();
expectTypeOf(eventMeta?.custom?.nested.answer).toEqualTypeOf<number | undefined>();

// @ts-expect-error public must be a boolean
defineRouteMeta({ public: "yes" });

defineRouteMeta({
  custom: {
    // @ts-expect-error nested answer must be a number
    nested: { answer: "42" },
    list: ["read", { enabled: true }],
    nullable: null,
  },
});
