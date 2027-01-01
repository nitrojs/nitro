import { defineRouteMeta, defineSchemaHandler } from "nitro";
import { UserSchema } from "../schema.ts";

defineRouteMeta({ openAPI: { description: "Unsupported validator metadata" } });

const validateBody = (schema: typeof UserSchema) => schema;

export default defineSchemaHandler({
  schema: { body: validateBody(UserSchema) },
  handler: (event) => event.context.safeBody(),
});
