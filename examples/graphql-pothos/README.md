Build a GraphQL API using Pothos for schema definition and GraphQL Yoga for request handling. This example demonstrates type-safe schema construction with Pothos object refs and field resolvers, served through Nitro's file-based routing.

## GraphQL Route

```ts [server/routes/graphql.ts]
import { createYoga } from "graphql-yoga";
import { defineHandler, type H3Event } from "nitro";
import { schema } from "../graphql/schema.ts";

const yoga = createYoga<{ event: H3Event }>({
  schema,
  fetchAPI: { Response },
});

export default defineHandler((event) => yoga.handleRequest(event.req as Request, { event }));
```

The Yoga instance is created once and reused across requests. The GraphQL endpoint is available at `/graphql`, and opening it in a browser shows the GraphiQL playground.

## Schema Builder

```ts [server/graphql/builder.ts]
import SchemaBuilder from "@pothos/core";
import type { H3Event } from "nitro";

export const builder = new SchemaBuilder<{
  Context: { event: H3Event };
}>({});

builder.queryType({});

// Make the builder depend on the schema in development, so that editing a schema file
// also reloads the builder (otherwise types are registered twice)
// https://github.com/hayes/pothos/issues/49#issuecomment-836056530
if (import.meta.dev) {
  import("./schema.ts");
}
```

Create a typed schema builder with the H3 event in context, so resolvers can access the current request. Schema files are auto-loaded via `import.meta.glob`:

```ts [server/graphql/schema.ts]
import { builder } from "./builder.ts";

// Run all side effects to add the fields
import.meta.glob("./schema/**/*.ts", { eager: true });

export const schema = builder.toSchema();
```

## Defining Types

Each type is defined in its own file using Pothos object refs:

```ts [server/graphql/schema/post.ts]
import { Comments, type IPost, Posts, Users } from "../../utils/data.ts";
import { builder } from "../builder.ts";
import { Comment } from "./comment.ts";
import { User } from "./user.ts";

export const Post = builder.objectRef<IPost>("Post");

Post.implement({
  fields: (t) => ({
    id: t.exposeID("id"),
    title: t.exposeString("title"),
    content: t.exposeString("content"),
    author: t.field({
      type: User,
      nullable: true,
      resolve: (post) => Users.get(post.authorId),
    }),
    comments: t.field({
      type: [Comment],
      resolve: (post) => [...Comments.values()].filter((comment) => comment.postId === post.id),
    }),
  }),
});

builder.queryFields((t) => ({
  post: t.field({
    type: Post,
    nullable: true,
    args: {
      id: t.arg.id({ required: true }),
    },
    resolve: (_root, args) => Posts.get(String(args.id)),
  }),
}));
```

Use `builder.objectRef` to bind TypeScript types to GraphQL types, then implement fields with resolvers. Use `builder.queryFields` to define the entry points for fetching data.
