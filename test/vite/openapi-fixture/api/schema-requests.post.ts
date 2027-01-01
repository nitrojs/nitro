import { defineHandler } from "nitro";
import { z } from "zod";
import { UserSchema } from "../schema-user.ts";

export default defineHandler(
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
