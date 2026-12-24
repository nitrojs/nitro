import { defineHandler } from "nitro/h3";
import { useKV } from "nitro/kv";

export default defineHandler(() => useKV("env-options").getItem("options"));
