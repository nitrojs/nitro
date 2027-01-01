import { defineRouteMeta } from "nitro";
import { defineSchemaHandler } from "nitro/h3";
import { z } from "zod";
import { UserSchema } from "../../schema-user.ts";

defineRouteMeta({
  openAPI: {
    responses: {
      199: { description: "Early hints", content: {} },
      400: {
        description: "Invalid identifier",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      },
      404: {
        description: "Missing user",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      },
    },
  },
});

export default defineSchemaHandler(
  {
    params: z.object({ id: z.string() }),
    responses: { 200: UserSchema },
  },
  async () => ({ id: "1", name: "Ada" })
);
