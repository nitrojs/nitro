import { defineRouteMeta, defineSchemaHandler } from "nitro";
import { z } from "zod";
import { UserSchema } from "../schema.ts";

defineRouteMeta({
  openAPI: {
    description: "Imported validator metadata",
    responses: { 199: { description: "Custom created" } },
  },
});

export default defineSchemaHandler(
  { query: z.object({ search: z.string().min(1) }), body: UserSchema },
  () => {
    throw new Error("Handlers must not execute during metadata extraction.");
  }
);
