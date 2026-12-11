import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "pathe";

const ESM_SYNTAX_RE =
  /(?:[\s;]|^)(?:import[\s\w*,{}]*from|import\s*["'*{]|export\b\s*(?:[*{]|default|class|type|function|const|var|let|async function)|import\.meta\b)/m;

const CJS_SYNTAX_RE = /\bmodule\.exports\b|\bexports\.\w|\brequire\s*\(/;

/**
 * Creates a check for whether Node.js can import a resolved file natively.
 *
 * A `.js` file with ESM syntax outside of a `"type": "module"` scope is written for
 * bundlers (e.g. `dayjs/esm`, with extensionless relative imports) and must be bundled.
 * Files with CommonJS syntax are left to Node.js.
 */
export function createNodeImportCheck(): (path: string) => Promise<boolean> {
  const results = new Map<string, Promise<boolean>>();
  const moduleScopes = new Map<string, boolean>();

  const isModuleScope = (dir: string): boolean => {
    let isModule = moduleScopes.get(dir);
    if (isModule === undefined) {
      try {
        isModule = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).type === "module";
      } catch {
        const parent = dirname(dir);
        isModule = parent !== dir && basename(dir) !== "node_modules" && isModuleScope(parent);
      }
      moduleScopes.set(dir, isModule);
    }
    return isModule;
  };

  return (path) => {
    if (!path.endsWith(".js")) {
      return Promise.resolve(true);
    }
    let result = results.get(path);
    if (!result) {
      result = isModuleScope(dirname(path))
        ? Promise.resolve(true)
        : readFile(path, "utf8").then(
            (code) => !ESM_SYNTAX_RE.test(code) || CJS_SYNTAX_RE.test(code),
            () => true
          );
      results.set(path, result);
    }
    return result;
  };
}
