import type { AccessContext } from "./_request.ts";
import type { DevAccess, ResolvedAccessControl } from "./guard.ts";
import { GRANT_TTL } from "./_grants.ts";
import { normalizeIP, refuseIPGrant } from "./_ip.ts";
import { boxed, describeClient, printable, ringTerminal } from "./_notify.ts";
import { accessPage, forbiddenResponse, securityHeaders } from "./_page.ts";

/** Query parameter of a page that checks the option to approve the address of the client. */
export const IP_PARAM = "ip";

const MAX_FORM_LENGTH = 4096;
const FORM_TIMEOUT = 5000;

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
  const accessURL = access.accessURL;
  if (ctx.method === "GET" || ctx.method === "HEAD") {
    const query = new URL(ctx.url, "http://localhost").searchParams;
    const back = query.get("return");
    if (info.allowed) {
      return redirect(isSitePath(back) ? back : baseURL);
    }
    return accessPage({
      accessURL,
      status: 200,
      returnTo: isSitePath(back) ? back : undefined,
      approveIP: query.has(IP_PARAM),
    });
  }
  const form = ctx.method === "POST" && !info.crossSite ? await readForm(ctx) : undefined;
  const action = form?.get("action");
  if (!form || (action !== "request" && action !== "verify")) {
    return forbiddenResponse({ reason: "access", json: false, message: "Invalid request." });
  }
  const back = form.get("return");
  const returnTo = isSitePath(back) ? back : undefined;
  if (info.allowed) {
    return redirect(returnTo || baseURL);
  }
  const { codes, notices } = access.state;
  const peer = normalizeIP(ctx.peer);
  const ip = printable(peer || "an unknown address", 64);
  const approveIP = form.get("ip") === "1";

  if (action === "request") {
    const label = describeClient(ctx.header("user-agent"));
    const created = codes.create(ip, label);
    // The code is only ever shown in the terminal: a request whose code cannot be shown is refused
    const shown =
      created &&
      notices.notify(
        `code:${created.request.expires}:${created.request.code}`,
        `Access code for ${ip} (${label}), valid for 5 minutes:\n\n${boxed(created.request.code)}\n`,
        { interval: 0, channel: "codes" }
      );
    if (!created || !shown) {
      if (created) {
        codes.delete(created.secret);
      }
      notifyPaused(access);
      return accessPage({
        accessURL,
        returnTo,
        status: 429,
        message: "Access cannot be requested right now. Try again later.",
      });
    }
    if (info.opts.notify) {
      ringTerminal("Development server: a device requests access");
    }
    return accessPage({
      accessURL,
      returnTo,
      status: 200,
      step: "verify",
      secret: created.secret,
      ip: peer,
      approveIP,
    });
  }

  const secret = (form.get("secret") || "").slice(0, 128);
  const code = (form.get("code") || "").slice(0, 32);
  const result = secret ? codes.verify(secret, code) : ({ status: "unknown" } as const);
  if (result.status === "wrong") {
    if (result.paused) {
      notifyPaused(access);
    }
    const left = result.remaining;
    return left > 0
      ? accessPage({
          accessURL,
          returnTo,
          status: 403,
          step: "verify",
          secret,
          ip: peer,
          approveIP,
          message: `Wrong code. ${left} ${left === 1 ? "try" : "tries"} left.`,
        })
      : accessPage({ accessURL, returnTo, status: 403, message: "Wrong code. Request a new one." });
  }
  if (result.status !== "approved") {
    if (result.status === "paused") {
      notifyPaused(access);
    }
    return accessPage({
      accessURL,
      returnTo,
      status: 410,
      message: "This request has ended. Request access again.",
    });
  }

  let session: string;
  try {
    session = await access.state.grants.add("session");
  } catch (error) {
    return notSaved(access, { ip, error, returnTo });
  }
  let ipRefused = false;
  let ipApproved = false;
  if (approveIP) {
    const refused = peer ? await refuseIPGrant(peer) : "it is unknown.";
    if (refused) {
      ipRefused = true;
      access.nitro.logger.info(`Not approving the IP address ${ip}: ${refused}`);
    } else {
      try {
        await access.state.grants.add("ip", peer);
      } catch (error) {
        await access.state.grants.remove("session", session).catch(() => {});
        return notSaved(access, { ip, error, returnTo });
      }
      ipApproved = true;
    }
  }
  access.nitro.logger.info(
    `Approved ${ip} (${result.request.label})${ipApproved ? " and its IP address" : ""} for 24 hours.`
  );
  const cookie = [
    `${access.state.cookieName}=${session}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${GRANT_TTL / 1000}`,
    ...(ctx.secure ? ["Secure"] : []),
  ].join("; ");
  const location = returnTo || baseURL;
  if (ipRefused) {
    return accessPage({
      accessURL,
      status: 200,
      step: "done",
      location,
      headers: { "set-cookie": cookie },
      message:
        "This browser is approved. Other requests from this address are not: it cannot be approved.",
    });
  }
  return redirect(location, { "set-cookie": cookie });
}

/** The path a blocked page request returns to once approved, and whether it asks for the IP option. */
export function pageReturn(url: string): { returnTo?: string; approveIP: boolean } {
  if (!isSitePath(url)) {
    return { approveIP: false };
  }
  const parsed = new URL(url, "http://localhost");
  const approveIP = parsed.searchParams.has(IP_PARAM);
  parsed.searchParams.delete(IP_PARAM);
  return { returnTo: approveIP ? parsed.pathname + parsed.search : url, approveIP };
}

/** Whether a value is a path of this site (to send a client back to). */
export function isSitePath(path: string | null): path is string {
  return (
    !!path &&
    path.length <= 2048 &&
    /^\/(?!\/)[^\\\u0000-\u001F\u007F]*$/.test(path) &&
    new URL(path, "http://localhost").origin === "http://localhost"
  );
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

function notSaved(access: DevAccess, opts: { ip: string; error: unknown; returnTo?: string }) {
  access.nitro.logger.info(
    `Cannot approve ${opts.ip}: the approval cannot be written to \`${access.state.dir}\` (${(opts.error as Error)?.message}).`
  );
  return accessPage({
    accessURL: access.accessURL,
    returnTo: opts.returnTo,
    status: 503,
    message: "The development server cannot save approvals. Check its terminal.",
  });
}

function redirect(location: string, headers?: Record<string, string>) {
  return new Response(null, {
    status: 303,
    headers: { ...securityHeaders("allowed"), location, ...headers },
  });
}

/** The form of the access page: a short URL-encoded body, read from clients without access. */
async function readForm(ctx: AccessContext): Promise<URLSearchParams | undefined> {
  const length = Number(ctx.header("content-length"));
  const type = ctx.header("content-type") || "";
  if (
    !/^application\/x-www-form-urlencoded\b/i.test(type) ||
    !Number.isInteger(length) ||
    length < 0 ||
    length > MAX_FORM_LENGTH
  ) {
    return;
  }
  let clear = () => {};
  const timeout = new Promise<undefined>((resolve) => {
    const timer = setTimeout(resolve, FORM_TIMEOUT);
    clear = () => clearTimeout(timer);
  });
  try {
    const text = await Promise.race([ctx.request().text(), timeout]).catch(() => undefined);
    return text === undefined || text.length > MAX_FORM_LENGTH
      ? undefined
      : new URLSearchParams(text);
  } finally {
    clear();
  }
}
