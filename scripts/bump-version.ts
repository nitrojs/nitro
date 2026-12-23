#!/bin/env node
import { promises as fsp } from "node:fs";
import { resolve } from "pathe";

const c = {
  cyan: (s: string) => `\x1B[36m${s}\x1B[0m`,
  green: (s: string) => `\x1B[32m${s}\x1B[0m`,
  yellow: (s: string) => `\x1B[33m${s}\x1B[0m`,
  gray: (s: string) => `\x1B[90m${s}\x1B[0m`,
  red: (s: string) => `\x1B[31m${s}\x1B[0m`,
  bold: (s: string) => `\x1B[1m${s}\x1B[0m`,
};

export function fmtDate(d: Date): string {
  const y = d.getFullYear() % 100;
  const m = (d.getMonth() + 1).toString().padStart(2, "0");
  const day = d.getDate().toString().padStart(2, "0");
  return `${y}${m}${day}`;
}

async function fetchExistingVersions(pkgName: string): Promise<string[]> {
  const url = `https://registry.npmjs.org/${pkgName}`;
  console.log(c.gray(`Fetching versions from npm registry for ${c.cyan(pkgName)}...`));
  try {
    const res = await fetch(url);
    if (!res.ok) {
      console.log(c.yellow(`  Registry returned ${res.status}, assuming first release`));
      return [];
    }
    const data = (await res.json()) as { versions?: Record<string, unknown> };
    const versions = Object.keys(data.versions || {});
    return versions;
  } catch (err) {
    console.log(c.yellow(`  Failed to fetch registry: ${err}`));
    return [];
  }
}

/** Resolves the next `3.0.YYMMDDNN` version, where `NN` is the release number of the day (from `00`). */
export async function resolveVersion(pkgName: string, dateStr: string): Promise<string> {
  const versions = await fetchExistingVersions(pkgName);
  const prefix = `3.0.${dateStr}`;

  let next = 0;
  for (const v of versions) {
    const rest = v.startsWith(prefix) ? v.slice(prefix.length) : "";
    if (/^\d{2}$/.test(rest)) {
      next = Math.max(next, Number(rest) + 1);
    }
  }
  if (next > 99) {
    throw new Error(`No release numbers left for ${dateStr} (max 100 per day)`);
  }

  const version = `${prefix}${next.toString().padStart(2, "0")}`;
  console.log(c.gray(`  Resolved version: ${c.cyan(version)}`));
  return version;
}

async function main() {
  const pkgPath = resolve(process.cwd(), "package.json");
  const pkg = JSON.parse(await fsp.readFile(pkgPath, "utf8"));
  const oldVersion = pkg.version;

  console.log(c.bold(`\nBump version\n`));

  const dateStr = fmtDate(new Date());
  console.log(c.gray(`Date: ${c.cyan(dateStr)}`));

  const newVersion = await resolveVersion(pkg.name, dateStr);

  console.log();
  console.log(`  ${c.cyan(pkg.name)} ${c.gray(oldVersion)} → ${c.green(newVersion)}`);

  pkg.version = newVersion;
  await fsp.writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

  console.log(c.green(`\nDone!\n`));
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1])) {
  main().catch((error) => {
    console.error(c.red(`\nError: ${error.message}\n`));
    process.exit(1);
  });
}
