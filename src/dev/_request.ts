import type { H3Event } from "h3";
import { isMarkedLocal } from "./access/guard.ts";

/**
 * Whether the access guard found a request to the dev server to come from the local machine.
 *
 * Used by dev-only debug endpoints (the VFS viewer, the task runner and the absolute project path
 * of the DevTools JSON), which approved devices do not reach either. In-process requests
 * (`nitro.fetch`) have no client, so they are not local.
 */
export function isLocalDevRequest(event: H3Event): boolean {
  return isMarkedLocal(event.req) || isMarkedLocal(event.runtime?.node?.req);
}
