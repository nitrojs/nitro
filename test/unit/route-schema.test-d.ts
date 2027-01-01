import { expectTypeOf, describe, it } from "vitest";
import { defineSchemaHandler } from "nitro";
import type { StandardIssue, NitroRouteResponse } from "nitro/types";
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
    defineSchemaHandler({
      schema: { query: querySchema },
      handler: async (event) => await event.context.safeQuery(),
    });
  });
});

describe("response schema types", () => {
  const responses = {
    200: z.object({ id: z.string(), count: z.number() }),
    404: z.object({ message: z.string() }),
  };

  it("infers a union of typed response payloads", () => {
    const quotedResponses = {
      "200": z.object({ quoted: z.literal(true) }),
      "404": z.object({ message: z.string() }),
    } as const;
    expectTypeOf<NitroRouteResponse<typeof quotedResponses>>().toEqualTypeOf<
      { quoted: true } | { message: string }
    >();
    defineSchemaHandler({ responses: quotedResponses }, async () => ({ quoted: true as const }));
    // @ts-expect-error Quoted response statuses keep strict payload checking.
    defineSchemaHandler({ responses: quotedResponses }, async () => ({ unexpected: true }));

    expectTypeOf<NitroRouteResponse<typeof responses>>().toEqualTypeOf<
      { id: string; count: number } | { message: string }
    >();
    defineSchemaHandler({ responses }, async () => ({ id: "1", count: 1 }));
    // @ts-expect-error Unknown response properties invalidate the declared contract.
    defineSchemaHandler({ responses }, async () => ({ id: 42, unexpected: true }));
  });
});
