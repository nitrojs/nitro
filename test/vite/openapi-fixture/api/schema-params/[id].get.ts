import { defineSchemaHandler } from "nitro";
import { z } from "zod";
import { LocationSchema } from "../../schema-user.ts";

export default defineSchemaHandler(
  { query: LocationSchema, params: LocationSchema },
  async (event) => await event.context.safeParams()
);
