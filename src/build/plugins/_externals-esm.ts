import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { basename, dirname, extname, join } from "pathe";
import type { OXC } from "../../utils/oxc.ts";

export async function isValidNodeExternal(
  resolvedPath: string,
  oxc: OXC,
  packageTypeCache: Map<string, string | undefined>
): Promise<boolean> {
  const ext = extname(resolvedPath);
  if (ext !== ".js" && ext !== ".mjs") {
    return true;
  }

  let code: string;
  try {
    code = await readFile(resolvedPath, "utf8");
  } catch {
    return true;
  }

  const { module, errors } = oxc.parseSync(resolvedPath, code, { lang: "js" });
  if (errors.length > 0 || !module.hasModuleSyntax) {
    return true;
  }

  if (ext === ".js" && getNearestPackageType(resolvedPath, packageTypeCache) === "commonjs") {
    return false;
  }

  const baseUrl = pathToFileURL(resolvedPath);
  const specifiers = [
    ...module.staticImports.map((entry) => entry.moduleRequest.value),
    ...module.staticExports.flatMap((entry) =>
      entry.entries.map((item) => item.moduleRequest?.value)
    ),
  ];
  for (const specifier of specifiers) {
    if (!specifier || (!specifier.startsWith("./") && !specifier.startsWith("../"))) {
      continue;
    }
    let target: string;
    try {
      target = fileURLToPath(new URL(specifier, baseUrl));
    } catch {
      return false;
    }
    if (!statSync(target, { throwIfNoEntry: false })?.isFile()) {
      return false;
    }
  }

  return true;
}

function getNearestPackageType(
  filePath: string,
  cache: Map<string, string | undefined>
): string | undefined {
  let dir = dirname(filePath);
  const visited: string[] = [];
  while (true) {
    if (cache.has(dir)) {
      const cached = cache.get(dir);
      for (const visitedDir of visited) {
        cache.set(visitedDir, cached);
      }
      return cached;
    }
    visited.push(dir);
    if (basename(dir) === "node_modules") {
      break;
    }
    const pkgPath = join(dir, "package.json");
    if (existsSync(pkgPath)) {
      let pkgType: string | undefined;
      try {
        pkgType = JSON.parse(readFileSync(pkgPath, "utf8")).type;
      } catch {
        /* ignore */
      }
      for (const visitedDir of visited) {
        cache.set(visitedDir, pkgType);
      }
      return pkgType;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  for (const visitedDir of visited) {
    cache.set(visitedDir, undefined);
  }
  return undefined;
}
