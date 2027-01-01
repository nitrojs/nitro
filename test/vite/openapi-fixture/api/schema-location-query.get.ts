import { defineSchemaHandler } from "nitro";
import { LocationSchema } from "../schema-user.ts";

export default defineSchemaHandler({ query: LocationSchema }, async (event) => {
  return await event.context.safeQuery();
});
