import type { AccessContext } from "./_request.ts";
import type { DevAccess, ResolvedAccessControl } from "./guard.ts";
import { CODE_TTL, formatCode } from "./_codes.ts";
import { GRANT_TTL } from "./_grants.ts";
import { normalizeIP, refuseIPGrant } from "./_ip.ts";
import { boxed, describeClient, printable, ringTerminal } from "./_notify.ts";
import {
  PAGE_CALL_HEADER,
  PAGE_CODE_HEADER,
  PAGE_IP_HEADER,
  PAGE_SECRET_HEADER,
  accessPage,
  securityHeaders,
} from "./_page.ts";
import { forbiddenResponse } from "./_page.ts";

/**
 * The access route (`/_nitro/access`): the page of clients that are not approved yet (`GET`), and
 * its calls (`POST`): `request` prints an access code in the terminal of the dev server, `verify`
 * checks the code typed on the device and answers with the session cookie.
 */
export async function handleAccessRoute(
  access: DevAccess,
  ctx: AccessContext,
  info: { opts: ResolvedAccessControl; allowed: boolean; crossSite: boolean }
): Promise<Response> {
  const baseURL = access.nitro.options.baseURL || "/";
  if (!info.opts.enabled) {
    return new Response(null, { status: 404, headers: securityHeaders("disabled") });
  }
  if (ctx.method === "GET" || ctx.method === "HEAD") {
    if (info.allowed) {
      const back = new URL(ctx.url, "http://localhost").searchParams.get("return");
      const location = isSitePath(back) ? back : baseURL;
      return new Response(null, {
        status: 303,
        headers: { ...securityHeaders("allowed"), location },
      });
    }
    return accessPage({ accessURL: access.accessURL, baseURL, status: 200 });
  }
  const kind = ctx.header(PAGE_CALL_HEADER);
  if (ctx.method !== "POST" || info.crossSite || (kind !== "request" && kind !== "verify")) {
    return forbiddenResponse({ reason: "access", json: true, message: "Invalid request." });
  }
  if (info.allowed) {
    return json(409, { message: "This device can already access the development server." });
  }
  const { codes, notices } = access.state;
  const peer = normalizeIP(ctx.peer);
  const ip = printable(peer || "an unknown address", 64);

  if (kind === "request") {
    const label = describeClient(ctx.header("user-agent"));
    const created = codes.create(ip, label);
    // The code is only ever shown in the terminal: a request whose code cannot be shown is refused
    const shown =
      created &&
      notices.notify(
        `code:${created.request.expires}:${created.request.code}`,
        `Access code for ${ip} (${label}), valid for 5 minutes:\n\n${boxed(formatCode(created.request.code))}\n`,
        { interval: 0, channel: "codes" }
      );
    if (!created || !shown) {
      if (created) {
        codes.delete(created.secret);
      }
      notifyPaused(access);
      return json(429, { message: "Access cannot be requested right now. Try again later." });
    }
    ringTerminal("Development server: a device requests access");
    return json(201, { secret: created.secret, expiresIn: CODE_TTL / 1000 });
  }

  const secret = ctx.header(PAGE_SECRET_HEADER) || "";
  // Headers only: calls of clients without access never read a body
  const code = (ctx.header(PAGE_CODE_HEADER) || "").slice(0, 32);
  const result = secret ? codes.verify(secret, code) : ({ status: "unknown" } as const);
  if (result.status === "wrong") {
    if (result.paused) {
      notifyPaused(access);
    }
    return json(403, {
      message: result.remaining > 0 ? "Wrong code." : "Wrong code. Request a new one.",
      remaining: result.remaining,
    });
  }
  if (result.status !== "approved") {
    if (result.status === "paused") {
      notifyPaused(access);
    }
    return json(410, { message: "This request has ended. Request access again." });
  }

  const session = await access.state.grants.add("session");
  let message = "Approved.";
  let ipApproved = false;
  if (ctx.header(PAGE_IP_HEADER) === "1") {
    const refused = peer ? await refuseIPGrant(peer) : "it is unknown.";
    if (refused) {
      message =
        "This browser is approved. Other apps of this device are not: its IP address cannot be approved.";
      access.nitro.logger.info(`Not approving the IP address ${ip}: ${refused}`);
    } else {
      await access.state.grants.add("ip", peer);
      ipApproved = true;
    }
  }
  access.nitro.logger.info(
    `Approved ${ip} (${result.request.label})${ipApproved ? " and its IP address" : ""} for 24 hours.`
  );
  const res = json(200, { status: "approved", message });
  res.headers.set(
    "set-cookie",
    [
      `${access.state.cookieName}=${session}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${GRANT_TTL / 1000}`,
      ...(ctx.secure ? ["Secure"] : []),
    ].join("; ")
  );
  return res;
}

function notifyPaused(access: DevAccess) {
  const until = access.state.codes.pausedUntil();
  if (until) {
    const minutes = Math.ceil((until - Date.now()) / 60_000);
    access.state.notices.notify(
      "codes-paused",
      `Access codes are paused for ${minutes} minutes: too many wrong codes were typed. Approve clients with \`nitro approve --ip <address>\` or \`nitro approve --token\` meanwhile.`,
      { interval: 5 * 60_000, channel: "codes" }
    );
  }
}

function isSitePath(path: string | null): path is string {
  return (
    !!path &&
    /^\/(?!\/)[^\\\u0000-\u001F\u007F]*$/.test(path) &&
    new URL(path, "http://localhost").origin === "http://localhost"
  );
}

function json(status: number, data: unknown) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...securityHeaders("access") },
  });
}
