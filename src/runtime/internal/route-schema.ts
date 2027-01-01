import type { OpenAPIV3_1 } from "@scalar/openapi-types";
import type { NitroRouteSchema, StandardSchemaV1 } from "../../types/router-schema.ts";

type ParameterObject = OpenAPIV3_1.ParameterObject;
type RequestBodyObject = OpenAPIV3_1.RequestBodyObject;
type ResponseObject = OpenAPIV3_1.ResponseObject;
type RequestObject = Pick<OpenAPIV3_1.OperationObject, "parameters" | "requestBody">;
type ResponseObjectMap = Record<string, ResponseObject>;

/** @internal Used by generated route metadata. */
export function getRequestOpenAPI(schema: NitroRouteSchema): RequestObject {
  const parameters = [
    ...getParameters(schema.query, "query"),
    ...getParameters(schema.params, "path"),
  ];
  const requestBody = getRequestBody(schema);
  return { ...(parameters.length > 0 && { parameters }), ...(requestBody && { requestBody }) };
}

/** @internal Used by generated route metadata. */
export function getResponseOpenAPI(
  responses: NonNullable<NitroRouteSchema["responses"]>
): ResponseObjectMap | undefined {
  const responsesObject: ResponseObjectMap = {};
  for (const [status, validator] of Object.entries(responses)) {
    const cached = responseCache.get(validator);
    const jsonSchema =
      cached === undefined
        ? toJsonSchema(validator, { location: `response ${status}`, direction: "output" })
        : cached;
    if (jsonSchema === undefined) continue;
    responseCache.set(validator, jsonSchema);
    responsesObject[status] = {
      description: "OK",
      content: { "application/json": { schema: jsonSchema as OpenAPIV3_1.SchemaObject } },
    };
  }
  return Object.keys(responsesObject).length > 0 ? responsesObject : undefined;
}

const schemaCache = new WeakMap<
  StandardSchemaV1,
  {
    parameters?: Partial<Record<"query" | "path", ParameterObject[]>>;
    requestBody?: RequestBodyObject;
  }
>();
const responseCache = new WeakMap<StandardSchemaV1, boolean | Record<string, any>>();

function getParameters(
  schema: StandardSchemaV1 | undefined,
  location: "query" | "path"
): ParameterObject[] {
  if (!schema) return [];
  const cached = schemaCache.get(schema);
  const cachedParameters = cached?.parameters?.[location];
  if (cachedParameters) return cachedParameters;
  const jsonSchema = toJsonSchema(schema, {
    location: location === "path" ? "params" : "query",
  });
  if (jsonSchema === undefined) return [];
  const properties =
    typeof jsonSchema === "object" && jsonSchema?.type === "object"
      ? jsonSchema.properties || {}
      : {};
  const required = new Set(typeof jsonSchema === "object" ? jsonSchema?.required || [] : []);
  const parameters: ParameterObject[] = [];
  for (const [name, property] of Object.entries(properties)) {
    const value = property as OpenAPIV3_1.SchemaObject & { $ref?: string };
    if (value.$ref) {
      console.warn(`Skipping unresolved $ref in the route ${location} schema.`);
      continue;
    }
    parameters.push({
      in: location,
      name,
      required: location === "path" || required.has(name),
      ...(value.description && { description: value.description }),
      schema: value,
    });
  }
  schemaCache.set(schema, {
    ...cached,
    parameters: { ...cached?.parameters, [location]: parameters },
  });
  return parameters;
}

function getRequestBody(schema: NitroRouteSchema): RequestBodyObject | undefined {
  if (!schema.body) return;
  const cached = schemaCache.get(schema.body);
  if (cached?.requestBody) return cached.requestBody;
  const jsonSchema = toJsonSchema(schema.body, { location: "body" });
  if (jsonSchema === undefined) return;
  const requestBody: RequestBodyObject = {
    content: {
      "application/json": { schema: jsonSchema as OpenAPIV3_1.SchemaObject },
    },
    required: true,
  };
  schemaCache.set(schema.body, { ...cached, requestBody });
  return requestBody;
}

export function toJsonSchema(
  schema: StandardSchemaV1,
  options: { location: string; direction?: "input" | "output" }
): boolean | Record<string, any> | undefined {
  const direction = options.direction || "input";
  const converter = schema["~standard"].jsonSchema?.[direction];
  if (typeof converter !== "function") {
    console.warn(
      `Route ${options.location} schema was omitted from OpenAPI (converter missing). Use a synchronous Standard Schema draft-2020-12 ${direction} converter or provide explicit route metadata.`
    );
    return;
  }
  try {
    const result = converter({ target: "draft-2020-12" });
    if (typeof (result as PromiseLike<unknown>)?.then === "function") {
      void Promise.resolve(result).catch(() => {});
      console.warn(
        `Route ${options.location} schema was omitted from OpenAPI (asynchronous ${direction} converter). Use a synchronous Standard Schema draft-2020-12 converter or provide explicit route metadata.`
      );
      return;
    }
    return result;
  } catch {
    console.warn(
      `Route ${options.location} schema was omitted from OpenAPI (converter threw). Fix the ${direction} converter or provide explicit route metadata.`
    );
  }
}
