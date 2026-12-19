import { defineHandler } from "h3";
import type { EventHandler, HTTPMethod } from "h3";
import type {
  Extensible,
  OpenAPI3,
  OperationObject,
  ParameterObject,
  PathItemObject,
  PathsObject,
} from "../../../types/openapi-ts.ts";
import { joinURL } from "ufo";
import { defu } from "defu";
import { handlersMeta } from "#nitro/virtual/routing-meta";
import { useRuntimeConfig } from "../runtime-config.ts";

// Served as /_openapi.json
export default defineHandler((event) => {
  const runtimeConfig = useRuntimeConfig();

  const base = runtimeConfig.app?.baseURL;
  const url = joinURL(new URL(event.req.url).origin, base);

  const meta = {
    title: "Nitro Server Routes",
    ...runtimeConfig.nitro?.openAPI?.meta,
  };

  const {
    paths,
    globals: { components, ...globalsRest },
  } = getHandlersMeta();

  const extensible: Extensible = Object.fromEntries(
    Object.entries(globalsRest).filter(([key]) => key.startsWith("x-"))
  );

  return {
    openapi: "3.1.0",
    info: {
      title: meta?.title,
      version: meta?.version || "1.0.0",
      description: meta?.description,
    },
    servers: [
      {
        url,
        ...(import.meta.dev ? { description: "Local Development Server" } : {}),
        variables: {},
      },
    ],
    paths,
    components,
    ...extensible,
  } satisfies OpenAPI3;
}) as EventHandler;

type OpenAPIGlobals = Pick<OpenAPI3, "components"> & Extensible;

function getHandlersMeta(): {
  paths: PathsObject;
  globals: OpenAPIGlobals;
} {
  const paths: PathsObject = {};
  let globals: OpenAPIGlobals = {};

  for (const h of handlersMeta) {
    const { $global, ...openAPI } = h.meta?.openAPI || {};

    // Global definitions of a hidden route can still be referenced by other routes
    if ($global) {
      // TODO: Warn on conflicting global definitions?
      globals = defu($global, globals);
    }

    // Route meta takes precedence over the `openAPIEnabled` route rule
    if ((h.meta?.openAPIEnabled ?? h.openAPIEnabled) === false) {
      continue;
    }

    const { route, parameters } = normalizeRoute(h.route || "");
    const tags = defaultTags(h.route || "");
    const method = (h.method || "get").toLowerCase() as Lowercase<HTTPMethod>;

    const item: PathItemObject = {
      [method]: {
        tags,
        responses: {
          200: { description: "OK" },
        },
        ...openAPI,
        parameters: mergeParameters(parameters, openAPI.parameters),
      } as OperationObject,
    };

    if (paths[route] === undefined) {
      paths[route] = item;
    } else if (!(h.ws && paths[route][method])) {
      Object.assign(paths[route], item);
    }
  }

  return { paths, globals };
}

function normalizeRoute(_route: string) {
  const parameters: ParameterObject[] = [];

  let anonymousCtr = 0;
  const route = _route
    .replace(/\\.|:(\w+)(?:\(\.\*\))?/g, (m, name) => (name ? `{${name}}` : m))
    .replace(/\/(\*)\//g, () => `/{param${++anonymousCtr}}/`)
    .replace(/\*\*{/, "{")
    .replace(/\/(\*\*)$/g, () => `/{*param${++anonymousCtr}}`);

  const paramMatches = route.matchAll(/{(\*?\w+)}/g);
  for (const match of paramMatches) {
    const name = match[1];
    if (!parameters.some((p) => p.name === name)) {
      parameters.push({
        name,
        in: "path",
        required: true,
        schema: { type: "string" },
      });
    }
  }

  return {
    route: route.replace(/\\(.)/g, (_, c) => (c === "{" ? "%7B" : c === "}" ? "%7D" : c)),
    parameters,
  };
}

function defaultTags(route: string) {
  const tags: string[] = [];

  if (route.startsWith("/api/")) {
    tags.push("API Routes");
  } else if (route.startsWith("/_")) {
    tags.push("Internal");
  } else {
    tags.push("App Routes");
  }

  return tags;
}

function mergeParameters(
  inferred: ParameterObject[],
  configured: OperationObject["parameters"]
): OperationObject["parameters"] {
  if (!configured?.length) {
    return inferred;
  }
  return [
    ...inferred.filter(
      (p) => !configured.some((c) => "name" in c && c.name === p.name && c.in === p.in)
    ),
    ...configured,
  ];
}
