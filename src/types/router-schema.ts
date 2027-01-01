import type { H3Event } from "h3";

type StandardJSONSchema = boolean | Record<string, any>;

export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => StandardResult<Output> | Promise<StandardResult<Output>>;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
    readonly jsonSchema?: {
      readonly input: (options: {
        readonly target: string;
        readonly libraryOptions?: Record<string, unknown>;
      }) => StandardJSONSchema | Promise<StandardJSONSchema>;
    };
  };
}

export type StandardResult<T> =
  | { readonly value: T; readonly issues?: undefined }
  | { readonly issues: readonly StandardIssue[] };

export interface StandardIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[];
}

/** @experimental Subject to change without notice. */
export interface NitroRouteSchema {
  query?: StandardSchemaV1;
  params?: StandardSchemaV1;
  body?: StandardSchemaV1;
}

export type NitroValidationResult<T> = StandardResult<T>;

export type NitroEventWithSchema<Schema extends NitroRouteSchema> = Omit<H3Event, "context"> & {
  context: H3Event["context"] & {
    schema: Schema;
    safeQuery: () => Promise<NitroValidationResult<NitroSchemaOutput<Schema, "query">>>;
    safeParams: () => Promise<NitroValidationResult<NitroSchemaOutput<Schema, "params">>>;
    safeBody: () => Promise<NitroValidationResult<NitroSchemaOutput<Schema, "body">>>;
  };
};

type NitroSchemaOutput<Schema extends NitroRouteSchema, Key extends keyof NitroRouteSchema> =
  NonNullable<Schema[Key]> extends infer Input extends StandardSchemaV1
    ? StandardSchemaOutput<Input>
    : unknown;

type StandardSchemaOutput<Schema extends StandardSchemaV1> = NonNullable<
  Schema["~standard"]["types"]
>["output"] extends infer Output
  ? Output
  : never;

/** @internal */
export interface NitroRouteSchemaMeta {
  openAPI?: {
    requestBody?: Record<string, unknown>;
    parameters?: Record<string, unknown>[];
  };
}
