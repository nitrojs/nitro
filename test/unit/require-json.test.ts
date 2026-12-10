import { describe, expect, it } from "vitest";
import type { Nitro } from "nitro/types";
import type { Plugin, TransformPluginContext, TransformResult } from "rollup";
import { requireJSON } from "../../src/build/plugins/require-json.ts";

type TransformHook = Extract<NonNullable<Plugin["transform"]>, { handler: unknown }>;

const nitro = { options: { rootDir: process.cwd() } } as Nitro;

const ctx = {
  resolve: async (id: string) =>
    id.includes("missing") ? null : { id, external: id.startsWith("external-pkg/") },
  warn: () => {},
} as unknown as TransformPluginContext;

async function transform(code: string, id = "/node_modules/pkg/lib/index.js") {
  const { handler, filter } = (await requireJSON(nitro)).transform as TransformHook;
  expect((filter!.code as RegExp).test(code)).toBe(true);
  const result = (await handler.call(ctx, code, id)) as Exclude<TransformResult, string>;
  return result?.code;
}

describe("require-json plugin", () => {
  it("inlines relative and bare-package JSON files", async () => {
    const code = await transform(
      [
        `import { createRequire } from "module";`,
        `const require = createRequire(import.meta.url);`,
        `const patch = require("../data/patch.json");`,
        `const syntaxes = require("mdn-data/css/syntaxes.json");`,
        `export const { version } = require("../package.json");`,
        `export const again = require("../package.json");`,
      ].join("\n")
    );
    expect(code).toMatchInlineSnapshot(`
      "import __nitro_require_json_0 from "../data/patch.json";
      import __nitro_require_json_1 from "mdn-data/css/syntaxes.json";
      import __nitro_require_json_2 from "../package.json";
      import { createRequire } from "module";

      const patch = __nitro_require_json_0;
      const syntaxes = __nitro_require_json_1;
      export const { version } = __nitro_require_json_2;
      export const again = __nitro_require_json_2;"
    `);
  });

  it("inlines direct calls and `module.createRequire`", async () => {
    const code = await transform(
      [
        `import * as mod from "node:module";`,
        `import { createRequire as cr } from "node:module";`,
        `export const a = cr(import.meta.url)("./a.json");`,
        `export const b = mod.createRequire(import.meta.url)("./b.json");`,
      ].join("\n")
    );
    expect(code).toContain(`export const a = __nitro_require_json_0;`);
    expect(code).toContain(`export const b = __nitro_require_json_1;`);
  });

  it("keeps `createRequire` when the binding is used for other modules", async () => {
    const code = await transform(
      [
        `import { createRequire } from "node:module";`,
        `const require = createRequire(import.meta.url);`,
        `export const data = require("./data.json");`,
        `export const addon = require("./addon.node");`,
        `export const lib = require("./lib.js");`,
        "export const dynamic = require(`./${name}.json`);",
        `export const variable = require(name);`,
        `export const missing = require("./missing.json");`,
        `export const external = require("external-pkg/data.json");`,
        `export const path = require.resolve("./other.json");`,
      ].join("\n")
    );
    expect(code).toContain(`const require = createRequire(import.meta.url);`);
    expect(code).toContain(`export const data = __nitro_require_json_0;`);
    for (const call of [
      `require("./addon.node")`,
      `require("./lib.js")`,
      "require(`./${name}.json`)",
      `require(name)`,
      `require("./missing.json")`,
      `require("external-pkg/data.json")`,
      `require.resolve("./other.json")`,
    ]) {
      expect(code).toContain(call);
    }
  });

  it.each([
    ["reassigned", `let require = createRequire(import.meta.url);\nrequire = other;`],
    ["passed around", `const require = createRequire(import.meta.url);\nuse(require);`],
    ["exported", `export const require = createRequire(import.meta.url);`],
    ["re-exported", `const require = createRequire(import.meta.url);\nexport { require };`],
    ["shadowed", `const require = createRequire(import.meta.url);\nfunction f(require) {}`],
    ["not top-level", `function f() {\n  const require = createRequire(import.meta.url);\n}`],
    ["created with another URL", `const require = createRequire(new URL(import.meta.url));`],
  ])("leaves a binding that is %s untouched", async (_, declaration) => {
    const result = await transform(
      [
        `import { createRequire } from "node:module";`,
        declaration,
        `export const data = require("./data.json");`,
      ].join("\n")
    );
    expect(result).toBeUndefined();
  });

  it.each([
    [
      `import { createRequire } from "node:module";`,
      `createRequire(import.meta.url)`,
      "createRequire",
    ],
    [`import * as mod from "node:module";`, `mod.createRequire(import.meta.url)`, "mod"],
  ])("leaves direct calls of a shadowed `%s` untouched", async (importLine, call, name) => {
    const result = await transform(
      [importLine, `export function f(${name}) {`, `  return ${call}("./data.json");`, `}`].join(
        "\n"
      )
    );
    expect(result).toBeUndefined();
  });

  it("inlines calls of a binding named `meta`", async () => {
    const code = await transform(
      [
        `import { createRequire } from "node:module";`,
        `const meta = createRequire(import.meta.url);`,
        `export const data = meta("./data.json");`,
      ].join("\n")
    );
    expect(code).toContain(`export const data = __nitro_require_json_0;`);
  });

  it("adds imports after the hashbang and directives", async () => {
    const code = await transform(
      [
        `#!/usr/bin/env node`,
        `"use strict";`,
        `import { createRequire } from "node:module";`,
        `export const data = createRequire(import.meta.url)("./data.json");`,
      ].join("\n")
    );
    expect(code).toMatchInlineSnapshot(`
      "#!/usr/bin/env node
      "use strict";
      import __nitro_require_json_0 from "./data.json";
      import { createRequire } from "node:module";
      export const data = __nitro_require_json_0;"
    `);
  });

  it("ignores `createRequire` not imported from `module`", async () => {
    const result = await transform(
      [
        `import { createRequire } from "./utils.js";`,
        `const require = createRequire(import.meta.url);`,
        `export const data = require("./data.json");`,
      ].join("\n")
    );
    expect(result).toBeUndefined();
  });

  it("does not parse modules without `createRequire(import.meta.url)`", async () => {
    const { filter } = (await requireJSON(nitro)).transform as TransformHook;
    const code = filter!.code as RegExp;
    expect(code.test(`const require = createRequire(__filename);`)).toBe(false);
    expect(code.test(`new URL("./file.json", import.meta.url)`)).toBe(false);
  });
});
