import type { AccessContext } from "./_request.ts";
import type { DevAccess, ResolvedProtection } from "./guard.ts";
import { GRANT_TTL } from "./_grants.ts";
import { normalizeIP } from "./_ip.ts";
import { describeClient, printable } from "./_notify.ts";
import { PENDING_TTL } from "./_pending.ts";
import {
  PAGE_CALL_HEADER,
  PAGE_SECRET_HEADER,
  accessPage,
  forbiddenResponse,
  securityHeaders,
} from "./_page.ts";

/**
 * The access route (`/_nitro/access`): the page of devices that are not approved yet (`GET`), and
 * its calls (`POST`) to request access and to collect the session cookie once approved.
 */
export async function handleAccessRoute(
  access: DevAccess,
  ctx: AccessContext,
  info: { opts: ResolvedProtection; allowed: boolean; crossSite: boolean }
): Promise<Response> {
  const baseURL = access.nitro.options.baseURL || "/";
  if (!info.opts.enabled) {
    return new Response(null, { status: 404, headers: securityHeaders("disabled") });
  }
  if (ctx.method === "GET" || ctx.method === "HEAD") {
    if (info.allowed) {
      const back = new URL(ctx.url, "http://localhost").searchParams.get("return");
      const location = back && /^\/(?![/\\])/.test(back) ? back : baseURL;
      return new Response(null, {
        status: 303,
        headers: { ...securityHeaders("allowed"), location },
      });
    }
    return accessPage({ accessURL: access.accessURL, baseURL, status: 200 });
  }
  const kind = ctx.header(PAGE_CALL_HEADER);
  if (ctx.method !== "POST" || info.crossSite || (kind !== "request" && kind !== "poll")) {
    return forbiddenResponse({ reason: "access", json: true, message: "Invalid request." });
  }
  const { pending, notices, cookieName } = access.state;

  if (kind === "request") {
    if (info.allowed) {
      return json(409, { message: "This device can already access the dev server." });
    }
    const ip = normalizeIP(ctx.peer) || "an unknown address";
    const label = describeClient(ctx.header("user-agent"));
    const created = pending.create(ip, label);
    if (!created) {
      return json(429, { message: "Too many devices are waiting for approval." });
    }
    notices.notify(
      `request:${ip}`,
      `Device access requested from ${printable(ip, 64)} (${label}). To approve, run: \`nitro approve <code shown on the device>\``,
      10_000
    );
    return json(201, { ...created, expiresIn: PENDING_TTL / 1000 });
  }

  const secret = ctx.header(PAGE_SECRET_HEADER) || "";
  const request = secret ? pending.get(secret) : undefined;
  if (!request) {
    return json(404, { message: "No pending request." });
  }
  if (!request.session) {
    return json(202, { status: "pending" });
  }
  pending.delete(secret);
  const cookie = [
    `${cookieName}=${request.session}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${GRANT_TTL / 1000}`,
    ...(ctx.secure ? ["Secure"] : []),
  ].join("; ");
  const res = json(200, { status: "approved" });
  res.headers.set("set-cookie", cookie);
  return res;
}

function json(status: number, data: unknown) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...securityHeaders("access") },
  });
}
