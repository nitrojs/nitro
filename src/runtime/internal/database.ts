import type { Database } from "db0";
import { createDatabase } from "db0";
import { connectionConfigs, traceDatabase } from "#nitro/virtual/database";
import { expandEnv } from "./env-expansion.ts";

const instances: Record<string, Database> = Object.create(null);

export function useDatabase(name = "default"): Database {
  if (instances[name]) {
    return instances[name];
  }
  if (!connectionConfigs[name]) {
    throw new Error(`Database connection "${name}" not configured.`);
  }
  const options = expandEnv(
    connectionConfigs[name].options || {},
    `database connection "${name}"`,
    { warn: import.meta.prerender }
  );
  return (instances[name] = traceDatabase(
    createDatabase(connectionConfigs[name].connector(options))
  ));
}
