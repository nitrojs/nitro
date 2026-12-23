// Echoes the options it is mounted with (`useKV("env-options").getItem("options")`).
export default function kvEnvDriver(options: Record<string, unknown>) {
  return {
    name: "kv-env",
    hasItem: (key: string) => key === "options",
    getItem: (key: string) => (key === "options" ? options : null),
    getKeys: () => ["options"],
  };
}
