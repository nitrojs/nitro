import { defineHandler } from "nitro/h3";

export default defineHandler((event) => {
  if (event.context.params?.id === "mutate") {
    return applyMutations(event.context);
  }
  return Object.fromEntries(
    Object.entries(event.context.matchedRules ?? {}).map(([name, rule]) => [name, rule.route])
  );
});

// Returns the names of the mutations that did not throw
function applyMutations({ routeRules, matchedRules }: Record<string, any>): string[] {
  const mutations: Record<string, () => void> = {
    "rule options": () => (routeRules.headers["x-matched"] = "mutated"),
    "rule set": () => (routeRules.added = true),
    "matched options": () => (matchedRules.headers.options["x-matched"] = "mutated"),
    "matched route": () => (matchedRules.headers.route = "mutated"),
    "matched params": () => (matchedRules.headers.params.id = "mutated"),
    "matched handler": () => (matchedRules.headers.handler.order = 100),
    "matched set": () => delete matchedRules.cors,
  };
  return Object.keys(mutations).filter((name) => {
    try {
      mutations[name]();
      return true;
    } catch {
      return false;
    }
  });
}
