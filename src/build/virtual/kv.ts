import { genImport, genSafeVariableName } from "knitwork";
import type { Nitro } from "nitro/types";
import { isDepInstalled, isLibOption } from "../../utils/dep.ts";
import { resolveKVDrivers } from "../../utils/storage.ts";
import type { ResolvedKVMount } from "../../utils/storage.ts";

export default function kv(nitro: Nitro) {
  return {
    id: "#nitro/virtual/kv",
    template: async () => {
      const mounts = await resolveKVDrivers(nitro.options);

      const driverImports = [...new Set(mounts.map((m) => m.driver))];
      const expandsEnv = mounts.some((m) => hasEnvPlaceholder(m.options));

      const tracingEnabled = !!(
        typeof nitro.options.tracingChannel === "object" && nitro.options.tracingChannel?.unstorage
      );

      return /* js */ `
import { createStorage } from 'unstorage'
${tracingEnabled ? `import { withTracing } from 'unstorage/tracing'` : ""}
import { assets } from '#nitro/virtual/server-assets'
${expandsEnv ? `import { expandEnv } from "#nitro/runtime/env-expansion"` : ""}

${driverImports.map((i) => genImport(i, genSafeVariableName(i))).join("\n")}

export function initKV() {
  const storage = createStorage({})
  storage.mount('/assets', assets)
  ${mounts
    .map(
      (m) =>
        `storage.mount('${m.path}', ${genSafeVariableName(m.driver)}(${genDriverOptions(nitro, m)}))`
    )
    .join("\n")}
  return ${tracingEnabled ? "withTracing(storage)" : "storage"}
}
`;
    },
  };
}

/**
 * Explicitly provide third-party libraries used by the driver via the `lib` option
 * so that they are statically analyzable by the bundler.
 */
function genDriverOptions(nitro: Nitro, mount: ResolvedKVMount) {
  const libs = mount.deps
    .filter(
      (dep) =>
        isLibOption(dep.option) &&
        mount.options[dep.option] === undefined &&
        isDepInstalled(dep.name, { dir: nitro.options.rootDir, projectOnly: true })
    )
    .map((dep) => `${dep.option}: () => import(${JSON.stringify(dep.import || dep.name)})`);

  let options = JSON.stringify(mount.options);
  if (hasEnvPlaceholder(mount.options)) {
    options = `expandEnv(${options}, ${JSON.stringify(`kv mount "${mount.path}"`)})`;
  }
  return libs.length > 0 ? `{ ...${options}, ${libs.join(", ")} }` : options;
}

function hasEnvPlaceholder(options: Record<string, any>) {
  return JSON.stringify(options).includes("{{");
}
