import type { Plugin } from "rollup";

const HOOK_ORDER = { pre: 0, post: 2 } as Record<string, number>;

const HOOK_NAMES = [
  "buildStart",
  "resolveId",
  "load",
  "transform",
  "buildEnd",
  "renderChunk",
  "generateBundle",
  "writeBundle",
  "closeBundle",
] as const;

export type HookName = (typeof HOOK_NAMES)[number];

/** Hooks of Nitro's (Rollup) build plugins run by the `rspack` builder. */
export const SUPPORTED_HOOKS: ReadonlySet<string> = new Set(HOOK_NAMES);

export type Hook = { plugin: Plugin; handler: (...args: any[]) => any; filter?: any };

export function sortedHooks(plugins: Plugin[], name: string): Hook[] {
  const hooks: (Hook & { order: number })[] = [];
  for (const plugin of plugins) {
    const hook = plugin[name as keyof Plugin] as any;
    if (!hook) {
      continue;
    }
    const handler = typeof hook === "function" ? hook : hook.handler;
    hooks.push({ plugin, handler, filter: hook.filter, order: HOOK_ORDER[hook.order] ?? 1 });
  }
  return hooks.sort((a, b) => a.order - b.order);
}

/** Hooks of a plugin that the `rspack` builder does not run. */
export function unsupportedHooks(plugin: Plugin): string[] {
  return Object.entries(plugin)
    .filter(([key, value]) => isHook(value) && isUnsupportedHook(key))
    .map(([key]) => key);
}

function isHook(value: unknown): boolean {
  return (
    typeof value === "function" ||
    (!!value && typeof value === "object" && typeof (value as any).handler === "function")
  );
}

function isUnsupportedHook(key: string) {
  return (
    !SUPPORTED_HOOKS.has(key) &&
    // Only hooks affecting the output (watch/options hooks are harmless; `api` and unplugin's
    // `*Include` helpers are not hooks)
    !/^(options|outputOptions|watchChange|closeWatcher|onLog|api|loadInclude|transformInclude)$/.test(
      key
    )
  );
}
