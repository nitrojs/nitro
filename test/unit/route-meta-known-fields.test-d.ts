import { defineRouteMeta } from "nitro";
import { defineHandler } from "nitro/h3";

// @ts-expect-error top-level OpenAPI misspellings must be rejected
defineRouteMeta({ openApi: { description: "Typo" } });

// @ts-expect-error custom metadata requires a declaration
defineRouteMeta({ unregistered: { arbitrary: ["values", 1, false, null] } });

defineHandler((event) => ({ public: event.context.matchedRoute?.meta?.public }));
