import type {
  EventHandler,
  EventHandlerObject,
  EventHandlerRequest,
  EventHandlerResponse,
  EventHandlerWithFetch,
  H3Event,
} from "h3";
import { defineHandler as defineH3Handler, getQuery, getRouterParams, readBody } from "h3";
import type {
  NitroEventWithSchema,
  NitroRouteResponse,
  NitroRouteSchema,
  StandardSchemaV1,
} from "../../types/router-schema.ts";
import { validate } from "./validation.ts";

type SchemaHandler<Schema extends NitroRouteSchema, Response> = (
  event: NitroEventWithSchema<NoInfer<Schema>>
) => Response;

type SchemaHandlerResponse<Schema extends NitroRouteSchema> =
  Schema["responses"] extends infer Responses extends Record<number | `${number}`, StandardSchemaV1>
    ? EventHandlerResponse<NitroRouteResponse<Responses> | globalThis.Response>
    : unknown;

type SchemaHandlerObject<Schema extends NitroRouteSchema> = Omit<
  EventHandlerObject<EventHandlerRequest, SchemaHandlerResponse<Schema>>,
  "handler"
> & {
  schema: Schema;
  handler?: SchemaHandler<Schema, SchemaHandlerResponse<Schema>>;
};

export function defineSchemaHandler<const Schema extends NitroRouteSchema>(
  schema: Schema,
  handler: SchemaHandler<Schema, SchemaHandlerResponse<Schema>>
): EventHandlerWithFetch<EventHandlerRequest, SchemaHandlerResponse<Schema>> & { schema: Schema };
export function defineSchemaHandler<const Schema extends NitroRouteSchema>(
  options: SchemaHandlerObject<Schema>
): EventHandlerWithFetch<EventHandlerRequest, SchemaHandlerResponse<Schema>> & { schema: Schema };
export function defineSchemaHandler<
  Request extends EventHandlerRequest = EventHandlerRequest,
  Response extends EventHandlerResponse = EventHandlerResponse,
>(handler: EventHandler<Request, Response>): EventHandlerWithFetch<Request, Response>;
export function defineSchemaHandler<
  Request extends EventHandlerRequest = EventHandlerRequest,
  Response extends EventHandlerResponse = EventHandlerResponse,
>(options: EventHandlerObject<Request, Response>): EventHandlerWithFetch<Request, Response>;
export function defineSchemaHandler(first: object | Function, second?: Function) {
  if (!second && !("schema" in first && first.schema)) {
    return defineH3Handler(first as unknown as EventHandler);
  }
  const schema = second
    ? first
    : (first as EventHandlerObject & { schema: NitroRouteSchema }).schema;
  const options = second ? { handler: second as EventHandler } : (first as EventHandlerObject);
  const handler = defineH3Handler({
    ...options,
    handler: (event: H3Event) => {
      const handlerEvent = event as NitroEventWithSchema<NitroRouteSchema>;
      handlerEvent.context.schema = schema as NitroRouteSchema;
      handlerEvent.context.safeQuery = () =>
        validate((schema as NitroRouteSchema).query, getQuery(event));
      handlerEvent.context.safeParams = () =>
        validate((schema as NitroRouteSchema).params, getRouterParams(event));
      handlerEvent.context.safeBody = () =>
        readBody(event).then((body) => validate((schema as NitroRouteSchema).body, body));
      return options.handler?.(event);
    },
  });
  return Object.assign(handler, { schema });
}
