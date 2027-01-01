import { getResponseStatus, HTTPError } from "h3";
import type { H3Event } from "h3";
import type {
  NitroEventWithSchema,
  NitroRouteResponse,
  NitroRouteSchema,
  NitroValidationResult,
  StandardSchemaV1,
} from "../../types/router-schema.ts";

export async function validate<Output>(
  schema: StandardSchemaV1<unknown, Output> | undefined,
  value: unknown
): Promise<NitroValidationResult<Output>> {
  if (!schema) return { value: value as Output };
  const result = await schema["~standard"].validate(value);
  if (result.issues) {
    return { issues: result.issues.map(({ message, path }) => ({ message, path })) };
  }
  return { value: result.value };
}

/** @experimental Validate a response payload for the current response status. */
export async function safeResponse<
  Responses extends Record<number | `${number}`, StandardSchemaV1>,
>(
  event: NitroEventWithSchema<NitroRouteSchema & { responses: Responses }>,
  value: NitroRouteResponse<Responses>
): Promise<Response> {
  const status = getResponseStatus(event as H3Event);
  const schema = event.context.schema.responses?.[status];
  if (!schema) {
    throw new HTTPError({ status: 500, message: "Response schema not found" });
  }
  const result = await validate(schema, value);
  if (result.issues) {
    throw new HTTPError({
      status: 500,
      message: "Response validation failed",
      cause: { issues: result.issues },
    });
  }
  return Response.json(result.value, { status });
}
