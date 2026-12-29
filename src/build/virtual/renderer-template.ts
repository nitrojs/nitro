import type { Nitro } from "nitro/types";
import { readFile } from "node:fs/promises";
import {
  compileTemplate,
  compileTemplateToModule,
  hasTemplateSyntax,
  RENDER_CONTEXT_KEYS,
} from "rendu";
import { prettyPath } from "../../utils/fs.ts";

const SSR_OUTLET = "<!--ssr-outlet-->";

export default function rendererTemplate(nitro: Nitro) {
  return {
    id: "#nitro/virtual/renderer-template",
    template: async () => {
      try {
        return await renderTemplateModule(nitro);
      } catch (error) {
        if (!nitro.options.dev) {
          throw error;
        }
        // Only the page fails in development, other routes keep working
        const message = error instanceof Error ? error.message : String(error);
        return /* js */ `export const rendererTemplate = () => { throw new Error(${JSON.stringify(message)}); };`;
      }
    },
    // Rebuilt by the bundler when the template changes (the Vite dev server transforms it again)
    watchFiles: () => {
      const template = nitro.options.renderer?.template;
      return nitro.options.dev && nitro.options.builder !== "vite" && typeof template === "string"
        ? [template]
        : [];
    },
  };
}

async function renderTemplateModule(nitro: Nitro): Promise<string> {
  let html = await readPageHTML(nitro);
  if (html === undefined) {
    return /* js */ `
import { HTTPResponse } from "h3";
export const rendererTemplate = () => new HTTPResponse("<!-- renderer.template is not set -->", { headers: { "content-type": "text/html; charset=utf-8" } });
`;
  }

  // Services are fetchable when built by the builder integration (e.g. `nitro/vite`)
  const hasServices = !!nitro._serviceLoader;
  if (
    hasServices &&
    nitro.options.services.ssr &&
    nitro.options.renderer?.static !== true &&
    html.includes(SSR_OUTLET)
  ) {
    html = html.replace(SSR_OUTLET, `{{{ fetchService("ssr", $REQUEST) }}}`);
  }

  const isStatic = nitro.options.renderer?.static ?? !hasTemplateSyntax(html);
  if (isStatic) {
    return /* js */ `
import { HTTPResponse } from "h3";
export const rendererTemplate = () => new HTTPResponse(${JSON.stringify(html)}, { headers: { "content-type": "text/html; charset=utf-8" } });
`;
  }

  const contextImports = [
    ...(hasServices ? [{ from: "nitro/services", name: "fetchService" }] : []),
    ...(nitro._pageTemplate?.context || []),
  ];
  const providers = {
    fetch: {
      import: { from: "nitro/app", name: "fetch" },
      value:
        "(resource, init, context) => fetch(resource, init, extendFetchContext(context, { rendererTemplate: true }))",
    },
    serverFetch: {
      import: { from: "nitro/app", name: "serverFetch" },
      value:
        "(resource, init, context) => serverFetch(resource, init, extendFetchContext(context, { rendererTemplate: true }))",
    },
    ...Object.fromEntries(
      contextImports.map((i) => [i.name, { import: { from: i.from, name: i.name } }])
    ),
  };
  const contextKeys = [...RENDER_CONTEXT_KEYS, ...Object.keys(providers)];
  try {
    compileTemplate(html, { contextKeys });
  } catch (error) {
    const file = nitro.options.renderer?.template;
    throw new Error(
      `Invalid renderer template${file ? ` (\`${prettyPath(file, false)}\`)` : ""}: ${(error as Error).message}`,
      { cause: error }
    );
  }
  const moduleCode = compileTemplateToModule(html, {
    importSource: "#nitro/runtime/rendu",
    exportName: "render",
    providers,
  });
  return /* js */ `
import { HTTPError } from "h3";
${moduleCode.includes("extendFetchContext(") ? 'import { extendFetchContext } from "#nitro/runtime/sub-request";\n' : ""}${moduleCode}
export const rendererTemplate = (request) => {
  if (request.context?.rendererTemplate) {
    throw new HTTPError({ status: 404 });
  }
  return render(request);
};
`;
}

async function readPageHTML(nitro: Nitro): Promise<string | undefined> {
  if (nitro._pageTemplate?.html) {
    return nitro._pageTemplate.html();
  }
  const template = nitro.options.renderer?.template;
  if (typeof template === "string") {
    return readFile(template, "utf8");
  }
}
