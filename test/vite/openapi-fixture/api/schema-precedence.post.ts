import { defineSchemaHandler, defineRouteMeta } from "nitro";
import { z } from "zod";
import { UserSchema } from "../schema-user.ts";

defineRouteMeta({
  openAPI: {
    parameters: [
      {
        in: "query",
        name: "search",
        required: true,
        description: "Explicit query metadata",
        schema: { type: "string", description: "Explicit query schema" },
      },
    ],
  },
});

export default defineSchemaHandler(
  {
    query: z.object({ search: z.string().optional() }),
    body: z.object({ user: UserSchema }),
  },
  async (event) => {
    const query = await event.context.safeQuery();
    const body = await event.context.safeBody();
    return { query, body };
  }
);
