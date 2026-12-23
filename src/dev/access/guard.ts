import type { Nitro, DevServerAccessControlOptions } from "nitro/types";
import { type AccessContext, TOKEN_HEADER } from "./_request.ts";
import type { Grant } from "./_grants.ts";
import { provider } from "std-env";
import { joinURL } from "ufo";
import { matchesCIDR, normalizeIP, refuseIPGrant } from "./_ip.ts";
import { describeClient, printable } from "./_notify.ts";
import { accessPage, forbiddenResponse } from "./_page.ts";
import { type AccessState, useAccessState } from "./_state.ts";
import {
  isCrossSiteRequest,
  isLocalRequest,
  isNavigationRequest,
  parseHostname,
} from "./_trust.ts";
import {
  TASK_RUN_RE,
  ipApprovalApplies,
  isInternalPath,
  isPageRequest,
  normalizePath,
} from "./_rules.ts";
import { IP_PARAM, handleAccessRoute, pageReturn } from "./_route.ts";

/**
 * Where a request reaches Nitro:
 *
 * - `listener`: a server Nitro or the bundler listens with (`nitro dev`, `vite dev`, Rsbuild).
 * - `embedded`: a framework passes it on from its own server (Vite or Rsbuild middleware mode,
 *   `createDevServer().fetch`). Protection is then opt-in.
 */
export type DevAccessMode = "listener" | "embedded";

/** The page of clients that are not approved yet (under `baseURL`). */
export const ACCESS_ROUTE = "/_nitro/access";

export interface AccessDecision {
  /** Send this instead of passing the request on. */
  response?: Response;
  /** Approval the request was allowed with (its connections close when it is revoked). */
  grant?: Grant;
}

export interface ResolvedAccessControl extends DevServerAccessControlOptions {
  enabled: boolean;
  trustLocal: boolean;
  notify: boolean;
}

const localRequests = new WeakSet<object>();

/**
 * Access guard of the dev server: only trusted clients reach what Nitro answers.
 *
 * Local requests pass. Others pass when `authorize` allows them or the client was approved (with an
 * access code typed on the device, or `nitro approve`); navigations otherwise get a page to request
 * access. Whatever the options,
 * internal routes are local-only and cross-site browser requests are refused.
 */
export class DevAccess {
  readonly nitro: Nitro;
  #state?: AccessState;
  #closed = false;

  constructor(nitro: Nitro) {
    this.nitro = nitro;
  }

  /** Shared state of the project (created on first use). */
  get state(): AccessState {
    return (this.#state ??= useAccessState(this.nitro.options.rootDir || process.cwd(), (msg) =>
      this.nitro.logger.info(msg)
    ));
  }

  /** Read the approvals of the project before the first request. */
  start(): Promise<void> {
    return this.state.grants.ready;
  }

  get accessURL(): string {
    return joinURL(this.nitro.options.baseURL || "/", ACCESS_ROUTE);
  }

  /** Access control options for requests arriving in `mode`. */
  resolve(mode: DevAccessMode): ResolvedAccessControl {
    const option = this.nitro.options.devServer?.accessControl;
    const env = process.env.NITRO_DEV_ACCESS_CONTROL;
    const disabled =
      option === false || env === "false" || env === "0" || provider === "stackblitz";
    const forced = env === "true" || env === "1";
    const opts = typeof option === "object" && option ? option : {};
    return {
      ...opts,
      enabled: !disabled && (forced || option !== undefined || mode === "listener"),
      trustLocal: opts.trustLocal !== false,
      notify: opts.notify !== false,
    };
  }

  /**
   * Decide on a request. The access credentials (session cookie, token header) are removed from it
   * either way. Errors refuse the request.
   */
  async check(ctx: AccessContext, mode: DevAccessMode): Promise<AccessDecision> {
    try {
      return await this.#check(ctx, mode);
    } catch (error) {
      this.nitro.logger.error("Dev server access check failed:", error);
      return { response: forbiddenResponse({ reason: "error", json: true, message: "Refused." }) };
    }
  }

  close() {
    if (!this.#closed) {
      this.#closed = true;
      this.#state?.release();
    }
  }

  async #check(ctx: AccessContext, mode: DevAccessMode): Promise<AccessDecision> {
    const opts = this.resolve(mode);
    const { cookieName, grants } = this.state;
    const credentials = ctx.credentials(cookieName);
    ctx.strip(cookieName);

    const local =
      (opts.trustLocal && isLocalRequest(ctx, opts)) ||
      (!!credentials.token && !!(await grants.find("local", credentials.token)));
    if (local) {
      markLocal(ctx);
    }
    const crossSite = isCrossSiteRequest(ctx, opts);
    const path = normalizePath(ctx.url, this.nitro.options.baseURL);

    if (path === ACCESS_ROUTE) {
      const allowed = local || (opts.enabled && !!(await this.#approval(ctx, opts, credentials)));
      return { response: await handleAccessRoute(this, ctx, { opts, allowed, crossSite }) };
    }

    if (isInternalPath(path)) {
      if (!local || crossSite) {
        return this.#refuse(ctx, "local-only", "This route only answers the local machine.");
      }
      if (TASK_RUN_RE.test(path) && ctx.method !== "POST") {
        return { response: new Response(null, { status: 405, headers: { allow: "POST" } }) };
      }
      return {};
    }

    if ((mode === "listener" || opts.enabled) && crossSite && !isNavigationRequest(ctx)) {
      return this.#refuse(ctx, "cross-site", "Cross-site requests are not allowed.");
    }
    if (!opts.enabled || local) {
      return {};
    }

    const ip = normalizeIP(ctx.peer);
    if (opts.authorize) {
      let result: Awaited<ReturnType<NonNullable<typeof opts.authorize>>>;
      try {
        result = await opts.authorize(ctx.request());
      } catch (error) {
        this.nitro.logger.error("`devServer.accessControl.authorize` failed:", error);
        result = false;
      }
      if (result === true) {
        return {};
      }
      if (result === false) {
        return this.#refuse(ctx, "denied", "Access denied.");
      }
      if (result instanceof Response) {
        return { response: result };
      }
    }

    const approval = await this.#approval(ctx, opts, credentials);
    if (approval) {
      return { grant: approval === true ? undefined : approval };
    }
    return this.#blocked(ctx, ip);
  }

  /** The approval a non-local request is allowed with, if any. */
  async #approval(
    ctx: AccessContext,
    opts: ResolvedAccessControl,
    credentials: { sessions: string[]; token?: string }
  ): Promise<Grant | true | undefined> {
    const { grants } = this.state;
    for (const session of credentials.sessions) {
      const grant = await grants.find("session", session);
      if (grant) {
        return grant;
      }
    }
    const token = credentials.token && (await grants.find("token", credentials.token));
    if (token) {
      return token;
    }
    // An IP approval trusts everything on that device, websites in its browser included
    const ip = normalizeIP(ctx.peer);
    if (!ip || !ipApprovalApplies(ctx, opts)) {
      return;
    }
    if (opts.trustedIPs?.some((range) => matchesCIDR(ip, range))) {
      return true;
    }
    return await grants.find("ip", ip);
  }

  async #blocked(ctx: AccessContext, ip: string | undefined): Promise<AccessDecision> {
    if (isPageRequest(ctx)) {
      return {
        response: accessPage({
          accessURL: this.accessURL,
          status: 403,
          ...(ctx.method === "GET" ? pageReturn(ctx.url) : {}),
        }),
      };
    }
    const client = describeClient(ctx.header("user-agent"));
    const address = printable(ip || ctx.peer || "an unknown address", 64);
    this.state.notices.notify(
      `blocked:${address}`,
      `Blocked ${address} (${client}). If this is your device: \`nitro approve --ip ${address}\`, or \`nitro approve --token\` for a token.`
    );
    const approvable = !!ip && !(await refuseIPGrant(ip));
    const command = approvable ? `nitro approve --ip ${ip}` : "nitro approve --token";
    return this.#refuse(ctx, "blocked", "This development server is protected.", [
      "To get access:",
      `- Run \`${command}\` in the project of the development server${approvable ? "" : `, and send the token in the \`${TOKEN_HEADER}\` header`}.`,
      `- Or open ${this.#approveLink(ctx)} in a browser on this device and type the access code shown in the terminal of the development server.`,
    ]);
  }

  #refuse(ctx: AccessContext, reason: string, message: string, hint?: string[]): AccessDecision {
    const json = !isPageRequest(ctx) && /json/.test(ctx.header("accept") || "json");
    return { response: forbiddenResponse({ reason, json, message, hint }) };
  }

  #approveLink(ctx: AccessContext): string {
    const path = `${this.nitro.options.baseURL || "/"}?${IP_PARAM}`;
    const host = parseHostname(ctx.host) ? ctx.host : undefined;
    return host ? `${ctx.secure ? "https" : "http"}://${host}${path}` : path;
  }
}

/** Whether the access guard found a request to come from the local machine. */
export function isMarkedLocal(target: object | undefined): boolean {
  return !!target && localRequests.has(target);
}

function markLocal(ctx: AccessContext) {
  for (const target of ctx.targets()) {
    localRequests.add(target);
  }
}
