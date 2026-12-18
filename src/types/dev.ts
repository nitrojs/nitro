import type { ServerRequest } from "srvx";

/**
 * Who can reach the dev server besides the local machine.
 *
 * @see https://nitro.build/config/dev#devserveraccesscontrol
 */
export interface DevServerAccessControlOptions {
  /**
   * Host names that count as the local machine, besides `localhost`, `*.localhost` and loopback
   * addresses (for example a custom hosts-file domain). A leading dot also matches subdomains
   * (`.myapp.test`).
   */
  trustedHosts?: string[];

  /**
   * IP addresses or ranges (`192.168.1.0/24`) that are always allowed, like devices approved with
   * `nitro approve --ip`. Use it for addresses that `nitro approve` refuses (loopback, the
   * default gateway, public addresses) only when no other client can connect from them.
   */
  trustedIPs?: string[];

  /**
   * Origins (`capacitor://localhost`, `https://app.example.com`) allowed to send cross-site
   * requests to the dev server. It grants no access by itself: the client still has to be local
   * or approved.
   */
  trustedOrigins?: string[];

  /**
   * Trust requests from the local machine without approval. Set it to `false` when the dev server
   * is behind a proxy or tunnel on the same machine: requests forwarded by it can look like local
   * ones, and every client then has to be approved.
   *
   * @default true
   */
  trustLocal?: boolean;

  /**
   * Ring the terminal bell and show a desktop notification (where the terminal supports one) when
   * a device requests access. The access code is printed either way.
   *
   * @default true
   */
  notify?: boolean;

  /**
   * Called for every request (and WebSocket upgrade) that is not local, before the approved
   * devices are checked.
   *
   * - `true`: allowed (this request only).
   * - `false`: refused with a 403, without offering to request access.
   * - A `Response`: sent as is (for example a redirect to a login page).
   * - `undefined`: continue with the approved devices, then offer to request access.
   *
   * `req.ip` is the address of the connected peer (IPv4-mapped IPv6 addresses as IPv4). Headers such as `x-forwarded-for` can be set
   * by any client unless the peer is a proxy you trust. A thrown error refuses the request.
   */
  authorize?: (
    req: ServerRequest
  ) => boolean | Response | undefined | void | Promise<boolean | Response | undefined | void>;
}
