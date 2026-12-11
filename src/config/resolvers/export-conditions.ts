import type { NitroOptions } from "nitro/types";

export function hostRuntimeCondition(): "bun" | "deno" | undefined {
  if (typeof (globalThis as any).Bun !== "undefined") {
    return "bun";
  }
  if (typeof (globalThis as any).Deno !== "undefined") {
    return "deno";
  }
}

export async function resolveExportConditionsOptions(options: NitroOptions) {
  options.exportConditions = _resolveExportConditions(options.exportConditions || [], {
    dev: options.dev,
    node: options.node,
    wasm: options.wasm !== false,
    // The prerenderer executes in a `node-worker` of the host runtime (Bun => Bun, Deno => Deno),
    // so include the host condition for packages to resolve their runtime-native entry.
    runtime: options.preset === "nitro-prerender" ? hostRuntimeCondition() : undefined,
  });
}

function _resolveExportConditions(
  userConditions: string[],
  opts: { dev: boolean; node: boolean; wasm?: boolean; runtime?: string }
) {
  const conditions: string[] = [...userConditions.filter((c) => !c.startsWith("!"))];

  if (opts.runtime) {
    conditions.push(opts.runtime);
  }

  conditions.push(opts.dev ? "development" : "production");

  if (opts.wasm) {
    conditions.push("wasm", "unwasm");
  }

  if (opts.node) {
    conditions.push("node");
  }

  const negated = new Set(userConditions.filter((c) => c.startsWith("!")).map((c) => c.slice(1)));

  return [...new Set(conditions)].filter((c) => !negated.has(c));
}
