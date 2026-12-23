---
navigation:
  category: integrations
icon: i-simple-icons-graphql
---

# GraphQL with Pothos

> Build a type-safe GraphQL API using Pothos for schema definition and GraphQL Yoga for request handling.

<!-- automd:ui-code-tree src="../../examples/graphql-pothos" default="server/routes/graphql.ts" ignore="README.md,GUIDE.md" expandAll -->

::code-tree{defaultValue="server/routes/graphql.ts" expandAll}

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: "./server",
});
```

```json [package.json]
{
  "type": "module",
  "scripts": {
    "build": "vite build",
    "dev": "vite dev",
    "preview": "vite preview"
  },
  "dependencies": {
    "@faker-js/faker": "^10.6.0",
    "@pothos/core": "^4.18.1",
    "graphql": "^17.1.0",
    "graphql-yoga": "^6.2.0"
  },
  "devDependencies": {
    "nitro": "latest",
    "vite": "latest"
  }
}
```

```json [tsconfig.json]
{
  "extends": "nitro/tsconfig"
}
```

```ts [vite.config.ts]
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [nitro()],
});
```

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

```ts [server/graphql/schema.ts]
import { builder } from "./builder.ts";

// Run all side effects to add the fields
import.meta.glob("./schema/**/*.ts", { eager: true });

export const schema = builder.toSchema();
```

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

```ts [server/utils/data.ts]
import { faker } from "@faker-js/faker";

export interface IUser {
  id: string;
  firstName: string;
  lastName: string;
}

export interface IPost {
  id: string;
  authorId: string;
  title: string;
  content: string;
}

export interface IComment {
  id: string;
  postId: string;
  authorId: string;
  comment: string;
}

export const Users = new Map<string, IUser>();
export const Posts = new Map<string, IPost>();
export const Comments = new Map<string, IComment>();

faker.seed(123);

// Create 100 users, posts and comments
for (let i = 1; i <= 100; i += 1) {
  Users.set(String(i), {
    id: String(i),
    firstName: faker.person.firstName(),
    lastName: faker.person.lastName(),
  });

  Posts.set(String(i), {
    id: String(i),
    authorId: String(faker.number.int({ min: 1, max: 100 })),
    title: faker.lorem.text(),
    content: faker.lorem.paragraphs(2),
  });

  Comments.set(String(i), {
    id: String(i),
    authorId: String(faker.number.int({ min: 1, max: 100 })),
    postId: String(faker.number.int({ min: 1, max: 100 })),
    comment: faker.lorem.text(),
  });
}
```

```ts [server/graphql/schema/comment.ts]
import { type IComment, Posts, Users } from "../../utils/data.ts";
import { builder } from "../builder.ts";
import { Post } from "./post.ts";
import { User } from "./user.ts";

export const Comment = builder.objectRef<IComment>("Comment");

Comment.implement({
  fields: (t) => ({
    id: t.exposeID("id"),
    comment: t.exposeString("comment"),
    author: t.field({
      type: User,
      nullable: true,
      resolve: (comment) => Users.get(comment.authorId),
    }),
    post: t.field({
      type: Post,
      resolve: (comment) => Posts.get(comment.postId),
    }),
  }),
});
```

```ts [server/graphql/schema/post.ts]
import { Comments, type IPost, Posts, Users } from "../../utils/data.ts";
import { builder } from "../builder.ts";
import { Comment } from "./comment.ts";
import { User } from "./user.ts";

const DEFAULT_PAGE_SIZE = 10;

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

  posts: t.field({
    type: [Post],
    nullable: true,
    args: {
      take: t.arg.int(),
      skip: t.arg.int(),
    },
    resolve: (_root, { skip, take }) =>
      [...Posts.values()].slice(skip ?? 0, (skip ?? 0) + (take ?? DEFAULT_PAGE_SIZE)),
  }),
}));
```

```ts [server/graphql/schema/user.ts]
import { Comments, type IUser, Posts, Users } from "../../utils/data.ts";
import { builder } from "../builder.ts";
import { Comment } from "./comment.ts";
import { Post } from "./post.ts";

export const User = builder.objectRef<IUser>("User");

User.implement({
  fields: (t) => ({
    id: t.exposeID("id"),
    firstName: t.exposeString("firstName"),
    lastName: t.exposeString("lastName"),
    fullName: t.string({
      resolve: (user) => `${user.firstName} ${user.lastName}`,
    }),
    posts: t.field({
      type: [Post],
      resolve: (user) => [...Posts.values()].filter((post) => post.authorId === user.id),
    }),
    comments: t.field({
      type: [Comment],
      resolve: (user) => [...Comments.values()].filter((comment) => comment.authorId === user.id),
    }),
  }),
});

builder.queryFields((t) => ({
  user: t.field({
    type: User,
    nullable: true,
    args: {
      id: t.arg.id({ required: true }),
    },
    resolve: (_root, args) => Users.get(String(args.id)),
  }),
}));
```

::

<!-- /automd -->

<!-- automd:file src="../../examples/graphql-pothos/README.md" -->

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

<!-- /automd -->

## Learn More

- [Pothos Documentation](https://pothos-graphql.dev/)
- [GraphQL Yoga](https://the-guild.dev/graphql/yoga-server)
- [Routing](/docs/routing)
