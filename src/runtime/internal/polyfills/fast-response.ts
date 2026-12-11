import { FastResponse } from "srvx";

if (
  typeof (globalThis as any).Bun === "undefined" &&
  typeof (globalThis as any).Deno === "undefined" &&
  globalThis.Response !== FastResponse
) {
  globalThis.Response = FastResponse;
}
