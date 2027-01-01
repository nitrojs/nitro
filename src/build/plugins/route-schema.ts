import { dirname, resolve } from "pathe";
import type { OXC } from "../../utils/oxc.ts";

const schemaNames: readonly string[] = ["query", "params", "body", "responses"];
const requestNames = ["query", "params", "body"] as const;

export function transformRouteSchema(
  code: string,
  id: string,
  oxc: OXC,
  options: { warn?: (message: string) => void } = {}
) {
  const transformRes = oxc.transformSync(id, code, { tsconfig: false });
  if (transformRes.errors.length > 0) return;
  const { program } = oxc.parseSync(id, code);
  const handlers = new Set<string>();
  const importedNames = new Set<string>();
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration" && statement.importKind !== "type") {
      for (const specifier of statement.specifiers || []) {
        if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue;
        importedNames.add(specifier.local.name);
      }
    }
    if (
      statement.type === "ImportDeclaration" &&
      ["nitro", "nitro/h3"].includes(statement.source.value)
    ) {
      for (const specifier of statement.specifiers || []) {
        if (
          specifier.type === "ImportSpecifier" &&
          (specifier.imported as { name: string }).name === "defineSchemaHandler"
        ) {
          handlers.add(specifier.local.name);
        }
      }
    }
  }
  const schema = findRouteSchema(program, handlers);
  if (!schema) return;
  const names = new Set<string>();
  findIdentifiers(schema, names);
  if ([...names].some((name) => !importedNames.has(name))) {
    (options.warn || console.warn)(
      `Cannot extract OpenAPI schema from \`${id}\`: schemas may only reference imported validators or inline literals. Import or inline them, or provide explicit local metadata with \`defineRouteMeta({ openAPI: ... })\`.`
    );
    return;
  }
  const declarations: string[] = [];
  const requestProperties: string[] = [];
  let hasResponses = false;
  for (const name of schemaNames) {
    const property = getProperty(schema, name);
    if (property) {
      findIdentifiers(property.value, names);
      declarations.push(
        `const _nitro_${name} = ${code.slice(property.value.start, property.value.end)};`
      );
      if (isRequestName(name)) requestProperties.push(`${name}: _nitro_${name}`);
      if (name === "responses") hasResponses = true;
    }
  }
  const imports = program.body
    .filter((statement: any) => statement.type === "ImportDeclaration")
    .map((statement: any) => renderSchemaImport(statement, id, names))
    .filter(Boolean)
    .join("\n");
  const requests = `getRequestOpenAPI({ ${requestProperties.join(", ")} })`;
  return {
    declarations: `${imports}\n${declarations.join("\n")}`,
    openAPICode: hasResponses
      ? `((responses) => ({ ...${requests}, ...(responses ? { responses } : {}) }))(getResponseOpenAPI(_nitro_responses))`
      : requests,
  };
}

function renderSchemaImport(statement: any, id: string, names: Set<string>) {
  if (statement.importKind === "type") return;
  const parts: string[] = [];
  const named: string[] = [];
  for (const specifier of statement.specifiers || []) {
    if (
      !names.has(specifier.local.name) ||
      (specifier.type === "ImportSpecifier" && specifier.importKind === "type")
    )
      continue;
    if (specifier.type === "ImportDefaultSpecifier") {
      parts.push(specifier.local.name);
    } else if (specifier.type === "ImportNamespaceSpecifier") {
      parts.push(`* as ${specifier.local.name}`);
    } else if (specifier.type === "ImportSpecifier") {
      const imported =
        specifier.imported.type === "Identifier"
          ? specifier.imported.name
          : JSON.stringify(specifier.imported.value);
      named.push(
        imported === specifier.local.name ? imported : `${imported} as ${specifier.local.name}`
      );
    }
  }
  if (named.length > 0) parts.push(`{ ${named.join(", ")} }`);
  if (parts.length === 0) return;
  const from = statement.source.value;
  const source = from.startsWith(".") ? resolve(dirname(id), from) : from;
  return `import ${parts.join(", ")} from ${JSON.stringify(source)};`;
}

function findIdentifiers(node: any, names: Set<string>, parent?: any) {
  if (!node || typeof node !== "object") return;
  if (
    node.type === "Identifier" &&
    (parent?.type !== "Property" || parent.key !== node || parent.computed) &&
    (parent?.type !== "MemberExpression" || parent.property !== node || parent.computed)
  ) {
    names.add(node.name);
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) findIdentifiers(child, names, node);
    } else if (value && typeof value === "object") {
      findIdentifiers(value, names, node);
    }
  }
}

function findRouteSchema(program: any, handlers: Set<string>): any | undefined {
  for (const statement of program.body) {
    if (
      statement.type !== "ExportDefaultDeclaration" ||
      statement.declaration.type !== "CallExpression"
    )
      continue;
    const call = statement.declaration;
    if (call.callee.type !== "Identifier" || !handlers.has(call.callee.name)) return;
    const args = call.arguments;
    if (args.length === 2 && args[0].type === "ObjectExpression") return args[0];
    if (args.length === 1 && args[0].type === "ObjectExpression") {
      const property = args[0].properties.find(
        (property: any) => getPropertyName(property) === "schema"
      );
      return property?.value?.type === "ObjectExpression" ? property.value : undefined;
    }
  }
}

function isRequestName(name: string): name is (typeof requestNames)[number] {
  return requestNames.includes(name as (typeof requestNames)[number]);
}

function getProperty(object: any, name: string): any {
  return object.properties.find((property: any) => getPropertyName(property) === name);
}

function getPropertyName(property: any): string | undefined {
  if (property.type !== "Property" || property.computed) return;
  const name = property.key.type === "Identifier" ? property.key.name : property.key.value;
  if (typeof name === "string") return name;
  if (property.key.type === "TemplateLiteral" && property.key.expressions.length === 0) {
    return property.key.quasis[0].value.cooked;
  }
}
