import { expectTypeOf, describe, it } from "vitest";
import { defineSchemaHandler } from "nitro";
import type { StandardIssue } from "nitro/types";
import { z } from "zod";
import { HTTPError } from "h3";

describe("request schema types", () => {
  it("infers validated inputs and safe results", () => {
    const querySchema = z.object({ page: z.coerce.number().default(1) });
    defineSchemaHandler(
      { query: querySchema, body: z.object({ name: z.string() }) },
      async (event) => {
        const query = await event.context.safeQuery();
        expectTypeOf(query.issues).toMatchTypeOf<readonly StandardIssue[] | undefined>();
        if ("issues" in query) {
          return new HTTPError({ status: 400, message: "Invalid query" });
        }
        expectTypeOf(query.value.page).toEqualTypeOf<number>();

        const body = await event.context.safeBody();
        if (!("issues" in body)) {
          expectTypeOf(body.value.name).toEqualTypeOf<string>();
        }
        return { page: query.value.page };
      }
    );
  });
});
