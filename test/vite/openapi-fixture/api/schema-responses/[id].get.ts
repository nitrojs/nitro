import { defineSchemaHandler } from "nitro";
import { z } from "zod";
import { UserSchema } from "../../schema-user.ts";
import { safeResponse } from "nitro/h3";

export default defineSchemaHandler({ responses: { 200: z.array(UserSchema) } }, async (event) =>
  safeResponse(event, [{ id: "1", name: "Ada" }])
);
