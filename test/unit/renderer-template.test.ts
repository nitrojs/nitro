import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "pathe";
import { describe, expect, it, vi } from "vitest";
import rendererTemplate from "../../src/build/virtual/renderer-template.ts";

const { appFetch } = vi.hoisted(() => ({ appFetch: vi.fn() }));

vi.mock("nitro/app", () => ({ fetch: appFetch, serverFetch: appFetch }));
vi.mock("#nitro/runtime/rendu", () => ({
  renderToResponse: (_template: unknown, { request, context }: any) =>
    Promise.all([
      context.fetch("/a", undefined, request),
      context.serverFetch("/b", undefined, { req: request, context: { foo: 2 } }),
      context.fetch("/c", undefined, { foo: 3 }),
    ]),
  createRenderResponse: () => ({ status: 200, statusText: "", headers: new Headers() }),
  renderContextToResponse: (template: any, ctx: any) => template(ctx),
}));

function renderModule(opts: { html: string; dev?: boolean; static?: boolean; ssr?: boolean }) {
  const nitro = {
    options: {
      dev: !!opts.dev,
      builder: "rolldown",
      renderer: { template: "/app/index.html", static: opts.static },
      services: opts.ssr ? { ssr: { entry: "/app/entry-server.ts" } } : {},
    },
    _pageTemplate: { html: () => opts.html },
    _serviceLoader: opts.ssr ? () => ({ import: "/app/entry-server.ts" }) : undefined,
  } as any;
  return rendererTemplate(nitro).template() as Promise<string>;
}

describe("renderer template", () => {
  const invalid = "<html><? if (true) { ?><body></body></html>";

  it("fails the build on template syntax errors, naming the template", async () => {
    await expect(renderModule({ html: invalid })).rejects.toThrow(
      /Invalid renderer template \(`.*index\.html`\): Template syntax error/
    );
  });

  // Other routes keep working in development: only the page fails
  it("throws on render in development for template syntax errors", async () => {
    const code = await renderModule({ html: invalid, dev: true });
    const dir = await mkdtemp(join(tmpdir(), "nitro-renderer-template-"));
    const file = join(dir, "renderer-template.mjs");
    await writeFile(file, code);
    const { rendererTemplate } = await import(pathToFileURL(file).href).finally(() =>
      rm(dir, { recursive: true, force: true })
    );
    expect(() => rendererTemplate()).toThrow(/Invalid renderer template.*Template syntax error/);
  });

  it("renders the ssr outlet with the service", async () => {
    const code = await renderModule({
      html: `<div id="app"><!--ssr-outlet--></div>`,
      ssr: true,
    });
    expect(code).toMatch(/import \{ fetchService\b[^}]*\} from "nitro\/services";/);
    expect(code).toContain(`fetchService("ssr", $REQUEST)`);
    expect(code).not.toContain("<!--ssr-outlet-->");
  });

  it("omits unused context helpers in production module", async () => {
    const code = await renderModule({ html: `<p>{{ $URL.pathname }}</p>` });
    expect(code).toContain("renderContextToResponse");
    expect(code).toContain("createRenderURL");
    expect(code).not.toContain("createRenderCookies");
    expect(code).not.toContain("createSetCookie");
    expect(code).not.toContain("createRedirect");
    expect(code).not.toContain("extendFetchContext");
    expect(code).not.toContain("nitro/app");
  });

  it("keeps the ssr outlet without a service", async () => {
    const code = await renderModule({ html: `<div id="app"><!--ssr-outlet--></div>` });
    expect(code).toContain("<!--ssr-outlet-->");
    expect(code).not.toContain("fetchService");
  });

  it("keeps static templates as is", async () => {
    const code = await renderModule({
      html: `<div id="app"><!--ssr-outlet--></div>`,
      static: true,
      ssr: true,
    });
    expect(code).toContain("<!--ssr-outlet-->");
    expect(code).not.toContain("fetchService");
  });

  it("forwards the parent request from fetch and serverFetch", async () => {
    const code = await renderModule({
      html: `<? await Promise.all([fetch("/a", undefined, $REQUEST), serverFetch("/b", undefined, { req: $REQUEST, context: { foo: 2 } }), fetch("/c", undefined, { foo: 3 })]) ?>`,
    });
    await mkdir(join(import.meta.dirname, ".tmp"), { recursive: true });
    const dir = await mkdtemp(join(import.meta.dirname, ".tmp", "renderer-template-"));
    const file = join(dir, "renderer-template.mjs");
    await writeFile(file, code);
    const { rendererTemplate } = await import(file).finally(() =>
      rm(dir, { recursive: true, force: true })
    );
    const request = new Request("http://localhost/") as Request & { context?: object };
    request.context = { foo: 1 };
    await rendererTemplate(request);
    expect(appFetch.mock.calls).toEqual([
      ["/a", undefined, { req: request, context: { foo: 1, rendererTemplate: true } }],
      ["/b", undefined, { req: request, context: { foo: 2, rendererTemplate: true } }],
      ["/c", undefined, { foo: 3, rendererTemplate: true }],
    ]);
    expect(appFetch.mock.calls[0][2].req).toBe(request);
  });
});
