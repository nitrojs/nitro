import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { dirname, join, relative, resolve } from "pathe";
import { parseSync } from "rolldown/utils";
import { describe, expect, it } from "vitest";

const rootDir = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const distDir = join(rootDir, "dist");
const publicTypesDeclaration = join(distDir, "types/index.d.mts");

// Direct Nitro dependencies referenced by the public declarations (Vite must stay absent).
const requiredPublicDependencies = ["env-runner", "h3", "ocache", "rou3", "srvx"];
const requiredTypeDependencies = ["@types/node", "undici-types"];

type AstRecord = Record<string, unknown>;

function asRecord(value: unknown): AstRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as AstRecord)
    : undefined;
}

function literalString(value: unknown): string | undefined {
  const node = asRecord(value);
  if (
    node &&
    (node.type === "Literal" || node.type === "StringLiteral") &&
    typeof node.value === "string"
  ) {
    return node.value;
  }
}

function isViteSpecifier(specifier: string): boolean {
  return /^vite(?:\/|$)/.test(specifier);
}

function collectModuleSpecifiers(file: string): string[] {
  const code = readFileSync(file, "utf8");
  const parsed = parseSync(file, code, { sourceType: "module" });
  expect(parsed.errors, `Failed to parse ${relative(rootDir, file)}`).toEqual([]);
  const specifiers: string[] = [];

  for (const match of code.matchAll(/^\/\/\/\s*<reference\s+types\s*=\s*["']([^"']+)["']/gm)) {
    specifiers.push(match[1]!);
  }

  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
      }
      return;
    }
    const node = asRecord(value);
    if (!node) {
      return;
    }
    switch (node.type) {
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
      case "TSImportType":
      case "ImportExpression": {
        const source = literalString(node.source);
        if (source) {
          specifiers.push(source);
        }
        break;
      }
      case "TSModuleDeclaration": {
        const id = typeof node.id === "string" ? node.id : literalString(node.id);
        if (node.kind === "module" && id) {
          specifiers.push(id);
        }
        break;
      }
      case "TSExternalModuleReference": {
        const source = literalString(node.expression);
        if (source) {
          specifiers.push(source);
        }
        break;
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (node.type === "TSModuleDeclaration" && key === "id" && typeof child === "string") {
        continue;
      }
      visit(child);
    }
  };
  visit(parsed.program);
  return specifiers;
}

function resolveDeclarationImport(fromFile: string, specifier: string): string | undefined {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base];
  if (base.endsWith(".mjs")) {
    candidates.unshift(`${base.slice(0, -4)}.d.mts`);
  } else if (base.endsWith(".js")) {
    candidates.unshift(`${base.slice(0, -3)}.d.ts`);
  } else {
    candidates.push(`${base}.d.mts`, `${base}.d.ts`);
  }
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}

function isViteDeclarationFile(file: string): boolean {
  const segments = relative(rootDir, file).split(/[\\/]/);
  const nodeModulesIndex = segments.lastIndexOf("node_modules");
  return nodeModulesIndex !== -1 && segments[nodeModulesIndex + 1] === "vite";
}

function linkDir(target: string, path: string): void {
  symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
}

describe("public nitro/types declarations", () => {
  it("do not reach Vite from the emitted declaration import graph", () => {
    expect(existsSync(publicTypesDeclaration), "Run `pnpm build` first").toBe(true);

    const visited = new Set<string>();
    const queue = [resolve(publicTypesDeclaration)];
    const bareSpecifiers = new Set<string>();
    const forbidden: string[] = [];

    while (queue.length > 0) {
      const file = queue.pop()!;
      if (visited.has(file)) {
        continue;
      }
      visited.add(file);

      for (const specifier of collectModuleSpecifiers(file)) {
        if (isViteSpecifier(specifier)) {
          forbidden.push(`${relative(rootDir, file)} -> ${specifier}`);
        }
        if (specifier.startsWith(".")) {
          const target = resolveDeclarationImport(file, specifier);
          if (!target) {
            throw new Error(
              `Cannot resolve declaration import "${specifier}" from ${relative(rootDir, file)}`
            );
          }
          if (isViteDeclarationFile(target)) {
            forbidden.push(`${relative(rootDir, file)} -> ${relative(rootDir, target)}`);
          }
          queue.push(target);
        } else {
          bareSpecifiers.add(specifier);
        }
      }
    }

    expect(forbidden).toEqual([]);
    expect([...bareSpecifiers].filter(isViteSpecifier)).toEqual([]);
    expect(visited.size).toBeGreaterThan(1);
  });

  it("compiles an isolated consumer without Vite and rejects plugin/devtools config", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "nitro-public-types-"));
    try {
      const modulesDir = join(tempDir, "node_modules");
      const nitroDir = join(modulesDir, "nitro");
      mkdirSync(nitroDir, { recursive: true });
      cpSync(join(rootDir, "package.json"), join(nitroDir, "package.json"));
      cpSync(distDir, join(nitroDir, "dist"), {
        recursive: true,
        filter: (source) => statSync(source).isDirectory() || source.endsWith(".d.mts"),
      });

      mkdirSync(join(modulesDir, "@types"), { recursive: true });
      for (const dependency of [...requiredPublicDependencies, ...requiredTypeDependencies]) {
        linkDir(join(rootDir, "node_modules", dependency), join(modulesDir, dependency));
      }

      writeFileSync(
        join(tempDir, "package.json"),
        JSON.stringify({ name: "nitro-types-consumer", private: true, type: "module" })
      );
      writeFileSync(join(tempDir, "consumer.ts"), consumerSource);
      writeFileSync(
        join(tempDir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              strict: true,
              noEmit: true,
              module: "NodeNext",
              moduleResolution: "NodeNext",
              target: "ES2022",
              skipLibCheck: false,
              types: ["node"],
            },
            include: ["consumer.ts"],
          },
          null,
          2
        )
      );

      expect(existsSync(join(modulesDir, "vite"))).toBe(false);
      const tscBin = fileURLToPath(
        new URL("./bin/tsc", import.meta.resolve("typescript/package.json"))
      );
      const result = await execa(process.execPath, [tscBin, "-p", "tsconfig.json"], {
        cwd: tempDir,
        reject: false,
      });
      expect(result.exitCode, `tsc failed:\n${result.stdout}\n${result.stderr}`).toBe(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

const consumerSource = `
import type {
  NitroHooks,
  NitroModule,
  NitroViteDevToolsIntegration,
} from "nitro/types";

type DevToolsContext = { docks: { register(id: string): void } };

const integration: NitroViteDevToolsIntegration<DevToolsContext> = {
  name: "my-devtools",
  config: {
    define: { MY_FEATURE: "true" },
    resolve: { alias: { "@example": "/example" } },
  },
  devtools: {
    async setup(context) {
      context.docks.register("my-devtools");
    },
  },
};

const module: NitroModule = {
  name: "my-module",
  setup(nitro) {
    nitro.hooks.hook("vite:devtools", (integrations) => {
      integrations.push(integration);
      integrations.push({
        name: "inline",
        config: { define: { INLINE: "true" } },
        devtools: {
          setup(context) {
            void context;
          },
        },
      });
    });
  },
};

const hook: NitroHooks["vite:devtools"] = (integrations) => {
  integrations.push(integration);
};

const invalidPlugins: NitroViteDevToolsIntegration = {
  name: "invalid-plugins",
  // @ts-expect-error config must not add root plugins
  config: { plugins: [{ name: "root-plugin" }] },
};

const invalidDevtools: NitroViteDevToolsIntegration = {
  name: "invalid-devtools",
  // @ts-expect-error config must not override the DevTools opt-in
  config: { devtools: true },
};

export { hook, invalidDevtools, invalidPlugins, module };
`;
