import { defineHandler } from "nitro/h3";

export default defineHandler((event) =>
  Object.fromEntries(
    Object.entries(event.context.matchedRules ?? {}).map(([name, rule]) => [name, rule.route])
  )
);
