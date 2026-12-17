import { FastResponse } from "srvx";

if (
  typeof (globalThis as Record<string, unknown>).Bun === "undefined" &&
  typeof (globalThis as Record<string, unknown>).Deno === "undefined" &&
  globalThis.Response !== FastResponse
) {
  globalThis.Response = FastResponse;
}
