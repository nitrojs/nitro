import { createYoga } from "graphql-yoga";
import { defineHandler, type H3Event } from "nitro";
import { schema } from "../graphql/schema.ts";

const yoga = createYoga<{ event: H3Event }>({
  schema,
  fetchAPI: { Response },
});

export default defineHandler((event) => yoga.handleRequest(event.req as Request, { event }));
