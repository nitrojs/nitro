import { defineTask } from "nitro/task";

export default defineTask({
  run({ context }) {
    const { cloudflare } = context as { cloudflare?: { env: Record<string, unknown> } };
    return { result: { variable: cloudflare?.env.TEST_VAR } };
  },
});
