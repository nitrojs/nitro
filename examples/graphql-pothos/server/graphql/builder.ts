import SchemaBuilder from "@pothos/core";
import type { H3Event } from "nitro";

export const builder = new SchemaBuilder<{
  Context: { event: H3Event };
}>({});

builder.queryType({});

// Make the builder depend on the schema in development, so that editing a schema file
// also reloads the builder (otherwise types are registered twice)
// https://github.com/hayes/pothos/issues/49#issuecomment-836056530
if (import.meta.dev) {
  import("./schema.ts");
}
