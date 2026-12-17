import { defineNitroPreset } from "../_utils/preset.ts";

const modelence = defineNitroPreset(
  {
    extends: "node-server",
    serveStatic: true,
  },
  {
    name: "modelence" as const,
  }
);

export default [modelence] as const;
