import { defineSchemaHandler } from "nitro";
import { z } from "zod";
import { RequestQuerySchema, UserSchema } from "../schema-user.ts";

export default defineSchemaHandler(
  {
    query: RequestQuerySchema,
    body: z.object({ user: UserSchema }),
  },
  async (event) => {
    const query = await event.context.safeQuery();
    const body = await event.context.safeBody();
    return { query, body };
  }
);
