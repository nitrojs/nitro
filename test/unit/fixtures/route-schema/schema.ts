import { z } from "zod";

export const UserSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
});
