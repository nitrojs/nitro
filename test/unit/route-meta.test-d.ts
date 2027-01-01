import type { H3Event } from "h3";
import type { NitroRouteMeta } from "nitro/types";
import { getRouteMeta } from "nitro/h3";
import { expectTypeOf } from "vitest";

declare const event: H3Event;

expectTypeOf(getRouteMeta(event)).toEqualTypeOf<NitroRouteMeta>();

const typedMeta = getRouteMeta<NitroRouteMeta & { public: boolean; custom: string }>(event);
expectTypeOf(typedMeta.public).toEqualTypeOf<boolean>();
expectTypeOf(typedMeta.custom).toEqualTypeOf<string>();
