import { defineRouteMeta, defineSchemaHandler } from "nitro";
import { z } from "zod";

defineRouteMeta({
  openAPI: { description: "Explicit metadata fallback" },
});

const LocalUserSchema = z.object({ value: z.string() });
const responses = { 200: LocalUserSchema };

export default defineSchemaHandler({ body: LocalUserSchema, responses }, () => ({ value: "OK" }));
