import { defineRouteMeta, defineSchemaHandler } from "nitro";
import { z } from "zod";
import { UserSchema } from "../../schema-user.ts";

defineRouteMeta({
  openAPI: {
    responses: {
      200: {
        description: "List of users",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      },
    },
  },
});

export default defineSchemaHandler({ responses: { 200: UserSchema } }, async () => ({
  id: "1",
  name: "Ada",
}));
