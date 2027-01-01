import { defineRouteMeta, defineSchemaHandler } from "nitro";
import { z } from "zod";

defineRouteMeta({
  openAPI: {
    summary: "Explicit summary",
    requestBody: { description: "Explicit body override" },
    responses: { 199: { description: "Custom created" } },
  },
});

export default defineSchemaHandler(
  {
    query: z.object({ preview: z.boolean().optional() }),
    params: z.object({ id: z.string() }),
    body: z.object({ title: z.string() }),
  },
  (event) => event.context.safeBody()
);
