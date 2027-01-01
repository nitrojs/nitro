import { z } from "zod";

export const UserSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
});

export const RequestQuerySchema = z.object({
  search: z.string().min(1).optional().describe("Search text"),
  page: z.coerce.number().int().min(1).optional().describe("Page number"),
  state: z.enum(["active", "archived"]).optional().describe("Result state"),
  contact: z.email().optional().describe("Contact email"),
});

export const LocationSchema = z.object({
  id: z.coerce.number().int().min(1).describe("Identifier"),
});
