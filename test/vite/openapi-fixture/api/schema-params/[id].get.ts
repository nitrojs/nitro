import { defineHandler } from "nitro";
import { z } from "zod";

export default defineHandler(
  { params: z.object({ id: z.coerce.number() }) },
  async (event) => await event.context.safeParams()
);
