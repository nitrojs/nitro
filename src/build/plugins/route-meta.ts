import { readFileSync } from "node:fs";
import { isAbsolute, join } from "pathe";
import { runtimeDir } from "#nitro/meta";
import type { Expression, Literal } from "estree";
import type { Nitro, NitroEventHandler } from "nitro/types";
import type { Plugin, RollupLog } from "rollup";
import type { Plugin as VitePlugin } from "vite";
import { viteDepPaths } from "../vite/_import.ts";
import { importOXC } from "../../utils/oxc.ts";
import { escapeRegExp } from "../../utils/regex.ts";
import { chain } from "../../utils/sync.ts";
import { transformRouteSchema } from "./route-schema.ts";

const PREFIX = "\0nitro:route-meta:";
const routeSchemaRuntime = join(runtimeDir, "internal/route-schema");

export async function routeMeta(nitro: Nitro) {
  let oxc = await importOXC({ dir: nitro.options.rootDir, paths: viteDepPaths(nitro) });
  return {
    name: "nitro:route-meta",
    // With `nitro/vite`, the running `vite` is only known once its config is resolved
    // (Vite only runs `buildStart` of the `client` environment in dev by default)
    perEnvironmentStartEndDuringDev: true,
    async buildStart() {
      oxc = await importOXC({ dir: nitro.options.rootDir, paths: viteDepPaths(nitro) });
    },
    resolveId: {
      order: "pre",
      // eslint-disable-next-line no-control-regex
      filter: { id: /^(?!\u0000)(.+)\?meta$/ },
      handler(id, importer, resolveOpts) {
        if (id.endsWith("?meta")) {
          return chain(this.resolve(id.replace("?meta", ""), importer, resolveOpts), (resolved) =>
            resolved ? PREFIX + resolved.id : undefined
          );
        }
      },
    },
    load: {
      order: "pre",
      filter: {
        id: new RegExp(`^${escapeRegExp(PREFIX)}`),
      },
      handler(id) {
        if (id.startsWith(PREFIX)) {
          const fullPath = id.slice(PREFIX.length);
          if (isAbsolute(fullPath)) {
            return readFileSync(fullPath, "utf8");
          } else {
            return "export default undefined;";
          }
        }
      },
    },
    transform: {
      order: "pre",
      filter: {
        id: new RegExp(`^${escapeRegExp(PREFIX)}`),
      },
      handler(code, id) {
        const { parseSync, transformSync } = oxc;
        let meta: NitroEventHandler["meta"] | null = null;

        try {
          const transformRes = transformSync(id, code, { tsconfig: false });
          if (transformRes.errors?.length > 0) {
            for (const error of transformRes.errors) {
              this.warn(error as unknown as RollupLog);
            }
            return {
              code: `export default {};`,
              map: null,
              moduleType: "js",
            };
          }

          // Not `this.parse()`, so the plugin also runs without a bundler (`builder: false`)
          const { program } = parseSync(id, transformRes.code, { lang: "js" });
          for (const node of program.body as any[]) {
            if (
              node.type === "ExpressionStatement" &&
              node.expression.type === "CallExpression" &&
              node.expression.callee.type === "Identifier" &&
              node.expression.callee.name === "defineRouteMeta" &&
              node.expression.arguments.length === 1
            ) {
              meta = astToObject(node.expression.arguments[0] as any);
              break;
            }
          }
        } catch (error) {
          nitro.logger.warn(`[handlers-meta] Cannot extra route meta for: ${id}: ${error}`);
        }

        const schema = transformRouteSchema(code, id.slice(PREFIX.length), oxc, {
          warn: (message) => nitro.logger.warn(message),
        });
        if (schema) {
          return {
            code: `import { getRequestOpenAPI, getResponseOpenAPI } from ${JSON.stringify(routeSchemaRuntime)};\n${schema.declarations}\nexport default { ...(${JSON.stringify(meta || {})}), openAPI: ${mergeOpenAPIMetadata((meta as any)?.openAPI, schema.openAPICode)} };`,
            map: null,
            moduleType: "js",
          };
        }

        return {
          code: `export default ${JSON.stringify(meta)};`,
          map: null,
          moduleType: "js",
        };
      },
    },
  } satisfies Plugin & Pick<VitePlugin, "perEnvironmentStartEndDuringDev">;
}

function mergeOpenAPIMetadata(
  explicit: NonNullable<NitroEventHandler["meta"]>["openAPI"],
  generated: string
): string {
  const explicitMetadata = JSON.stringify(explicit || {});
  return `((generated, explicit) => ({ ...generated, ...explicit, ...(generated.responses && explicit.responses ? { responses: { ...generated.responses, ...explicit.responses } } : {}) }))(${generated}, ${explicitMetadata})`;
}

function astToObject(node: Expression | Literal): any {
  switch (node.type) {
    case "ObjectExpression": {
      const obj: Record<string, any> = {};
      for (const prop of node.properties) {
        if (prop.type === "Property") {
          const key = (prop.key as any).name ?? (prop.key as any).value;
          obj[key] = astToObject(prop.value as any);
        }
      }
      return obj;
    }
    case "ArrayExpression": {
      return node.elements.map((el) => astToObject(el as any)).filter((obj) => obj !== undefined);
    }
    case "Literal": {
      return node.value;
    }
    // No default
  }
}
