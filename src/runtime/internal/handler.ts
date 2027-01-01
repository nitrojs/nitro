import type {
  EventHandler,
  EventHandlerObject,
  EventHandlerRequest,
  EventHandlerResponse,
  EventHandlerWithFetch,
  H3Event,
} from "h3";
import { defineHandler as defineH3Handler, getQuery, getRouterParams, readBody } from "h3";
import type { NitroEventWithSchema, NitroRouteSchema } from "../../types/router-schema.ts";
import { validate } from "./validation.ts";

type SchemaHandler<Schema extends NitroRouteSchema, Response> = (
  event: NitroEventWithSchema<Schema>
) => Response;

type SchemaHandlerObject<
  Schema extends NitroRouteSchema,
  Response extends EventHandlerResponse,
> = Omit<EventHandlerObject<EventHandlerRequest, Response>, "handler"> & {
  schema: Schema;
  handler?: SchemaHandler<Schema, Response>;
};

export function defineSchemaHandler<
  const Schema extends NitroRouteSchema,
  Response extends EventHandlerResponse,
>(
  schema: Schema,
  handler: SchemaHandler<Schema, Response>
): EventHandlerWithFetch<EventHandlerRequest, Response> & { schema: Schema };
export function defineSchemaHandler<
  const Schema extends NitroRouteSchema,
  Response extends EventHandlerResponse,
>(
  options: SchemaHandlerObject<Schema, Response>
): EventHandlerWithFetch<EventHandlerRequest, Response> & { schema: Schema };
export function defineSchemaHandler(first: object, second?: Function) {
  const schema = second ? first : (first as SchemaHandlerObject<NitroRouteSchema, unknown>).schema;
  const options = second ? { handler: second as EventHandler } : (first as EventHandlerObject);
  const handler = defineH3Handler({
    ...options,
    handler: (event: H3Event) => {
      const handlerEvent = event as NitroEventWithSchema<NitroRouteSchema>;
      handlerEvent.context.schema = schema;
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
