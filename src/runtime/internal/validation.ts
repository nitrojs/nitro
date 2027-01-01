import type { NitroValidationResult, StandardSchemaV1 } from "../../types/router-schema.ts";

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
