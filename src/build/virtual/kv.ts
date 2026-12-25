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

      const tracingEnabled = !!(
        (typeof nitro.options.tracingChannel === "object" &&
          nitro.options.tracingChannel?.unstorage) ||
        (nitro.options.serverTiming && nitro.options.serverTiming.kv)
      );

      return /* js */ `
import { createStorage } from 'unstorage'
${tracingEnabled ? `import { withTracing } from 'unstorage/tracing'` : ""}
import { assets } from '#nitro/virtual/server-assets'
import { mountKV } from '#nitro/runtime/kv-mount'

${driverImports.map((i) => genImport(i, genSafeVariableName(i))).join("\n")}

export function initKV() {
  const storage = createStorage({})
  storage.mount('/assets', assets)
  ${mounts
    .map(
      (m) =>
        `mountKV(storage, ${JSON.stringify(m.path)}, ${genSafeVariableName(m.driver)}, ${genDriverOptions(nitro, m)})`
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

  const options = JSON.stringify(mount.options);
  return libs.length > 0 ? `{ ...${options}, ${libs.join(", ")} }` : options;
}
