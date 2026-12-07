import type { IncomingMessage } from "node:http";
import type { NitroDevApp } from "../../dev/app.ts";
import { ASSET_EXT_RE } from "../../utils/regex.ts";

export type DevApp = Pick<NitroDevApp, "matchRoute">;

/** Whether a request matches a Nitro route other than a root catch-all (or a dev app route). */
export function isExplicitRoute(devApp: DevApp, req: IncomingMessage): boolean {
  return !!devApp.matchRoute(req.method || "GET", req.url!).explicit;
}

/** Whether a request is a page navigation (`GET` for HTML, without a file extension or `.html`). */
export function isPageRequest(req: IncomingMessage): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return false;
  }
  const fetchDest = req.headers["sec-fetch-dest"];
  const accept = req.headers.accept || "";
  if (fetchDest ? fetchDest !== "document" : !accept.includes("text/html")) {
    return false;
  }
  const pathname = req.url!.split(/[?#]/, 1)[0]!;
  return !/\.[a-z0-9]+$/i.test(pathname) || pathname.endsWith(".html");
}

/**
 * Whether a request is an asset load (a concrete `Sec-Fetch-Dest` other than a document, or an asset
 * extension without `text/html` accepted). A catch-all answering it with a page means the asset is
 * missing (same heuristics as `nitro/vite`).
 */
export function isAssetRequest(req: IncomingMessage): boolean {
  if (req.method && req.method !== "GET" && req.method !== "HEAD") {
    return false;
  }
  const fetchDest = req.headers["sec-fetch-dest"];
  if (typeof fetchDest === "string" && fetchDest !== "empty") {
    return !/^(?:document|iframe|frame)$/.test(fetchDest);
  }
  const ext = req.url!.split(/[?#]/, 1)[0]!.match(/\.([a-z0-9]+)$/i)?.[1];
  return !!ext && ASSET_EXT_RE.test(ext) && !/\btext\/html\b/.test(req.headers.accept || "");
}
