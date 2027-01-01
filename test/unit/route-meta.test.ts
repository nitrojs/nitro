import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ViteDevServer } from "vite";
import type { Nitro } from "nitro/types";
import { createServer } from "vite";
import { routeMeta } from "../../src/build/plugins/route-meta.ts";
import { transformRouteSchema } from "../../src/build/plugins/route-schema.ts";
import { importOXC } from "../../src/utils/oxc.ts";

const fixtureDir = new URL("fixtures/route-schema/", import.meta.url);
const rootDir = fileURLToPath(fixtureDir);
const importedPath = fileURLToPath(new URL("handlers/imported.get.ts", fixtureDir));
const fixturePath = (name: string) => fileURLToPath(new URL(name, fixtureDir));

describe("route schema extraction", () => {
  it("supports imported validators without local declarations", async () => {
    const source = readFileSync(importedPath, "utf8");
    const transformed = transformRouteSchema(source, importedPath, await importOXC());
    expect(transformed?.declarations).toContain("UserSchema");
    expect(transformed?.declarations).not.toContain("defineSchemaHandler");
    expect(transformed?.openAPICode).toContain("body: _nitro_body");
  });

  it("falls back to explicit metadata for unsupported local aliases with a warning", async () => {
    const sourcePath = fileURLToPath(new URL("handlers/local.get.ts", fixtureDir));
    const warn = vi.fn();
    const transformed = transformRouteSchema(
      readFileSync(sourcePath, "utf8"),
      sourcePath,
      await importOXC(),
      { warn }
    );
    expect(transformed).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("defineRouteMeta"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("local"));
  });

  it("falls back for an imported schema evaluated by an unsupported local helper", async () => {
    const sourcePath = fixturePath("handlers/unsupported.get.ts");
    const warn = vi.fn();
    expect(
      transformRouteSchema(readFileSync(sourcePath, "utf8"), sourcePath, await importOXC(), {
        warn,
      })
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("inline literals"));
  });
});

describe("generated route schema modules", () => {
  let server: ViteDevServer;
  const warn = vi.fn();

  beforeAll(async () => {
    const nitro = { options: { rootDir }, logger: { warn } } as unknown as Nitro;
    server = await createServer({
      root: rootDir,
      logLevel: "error",
      plugins: [await routeMeta(nitro)],
      server: { middlewareMode: true, hmr: false },
    });
  }, 30_000);

  afterAll(() => server?.close());

  it("evaluates imported and inline validators with local module resolution", async () => {
    const module = await server.ssrLoadModule("/handlers/imported.get.ts?meta");
    expect(module.default.openAPI).toEqual({
      description: "Imported validator metadata",
      parameters: [
        {
          in: "query",
          name: "search",
          required: true,
          schema: { type: "string", minLength: 1 },
        },
      ],
      requestBody: {
        content: {
          "application/json": {
            schema: expect.objectContaining({
              type: "object",
              properties: {
                id: { type: "string", minLength: 1 },
                name: { type: "string" },
              },
            }),
          },
        },
        required: true,
      },
      responses: { "199": { description: "Custom created" } },
    });
  });

  it("loads the explicit metadata fallback for unsupported locals", async () => {
    await expect(server.ssrLoadModule("/handlers/local.get.ts?meta")).resolves.toMatchObject({
      default: { openAPI: { description: "Explicit metadata fallback" } },
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("defineRouteMeta"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("local"));
  });
});
