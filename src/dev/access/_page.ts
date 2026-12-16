import { createHash } from "node:crypto";

/** Response header naming the reason a request was refused (for tests and debugging). */
export const ACCESS_HEADER = "x-nitro-access";

/** Request header of the calls of the access page (any other origin needs a CORS preflight). */
export const PAGE_CALL_HEADER = "x-nitro-access";
export const PAGE_SECRET_HEADER = "x-nitro-access-secret";

const style = /* css */ `
:root{color-scheme:light dark;font-family:system-ui,sans-serif}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:Canvas;color:CanvasText}
main{max-width:28rem;padding:2rem;text-align:center;line-height:1.5}
h1{font-size:1.4rem;margin:0 0 .5rem}
p{margin:.5rem 0;opacity:.85}
button{font:inherit;padding:.6rem 1.4rem;margin-top:1rem;border-radius:.5rem;border:1px solid;cursor:pointer}
#code{font:700 2rem ui-monospace,monospace;letter-spacing:.3rem;margin:1rem 0}
code{font-family:ui-monospace,monospace}
[hidden]{display:none}`;

const script = /* js */ `
(() => {
  const root = document.documentElement;
  const url = root.dataset.access;
  const $ = (id) => document.getElementById(id);
  const key = "nitro-dev-access";
  let state = JSON.parse(sessionStorage.getItem(key) || "null");
  const show = (text) => ($("status").textContent = text);
  const done = () => {
    sessionStorage.removeItem(key);
    if (location.pathname !== url) return location.reload();
    const back = new URLSearchParams(location.search).get("return");
    location.replace(back && /^\\/(?![\\/\\\\])/.test(back) ? back : root.dataset.base);
  };
  const call = (kind) =>
    fetch(url, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: { "x-nitro-access": kind, "x-nitro-access-secret": state ? state.secret : "" },
    });
  const reset = (text) => {
    sessionStorage.removeItem(key);
    state = null;
    $("pending").hidden = true;
    $("request").hidden = false;
    $("request").disabled = false;
    show(text);
  };
  const poll = async () => {
    const res = await call("poll").catch(() => undefined);
    if (res && res.status === 200) return done();
    if (!res || res.status === 202) return setTimeout(poll, 2000);
    reset("The request expired. You can request access again.");
  };
  const waiting = () => {
    $("request").hidden = true;
    $("pending").hidden = false;
    $("code").textContent = state.code;
    show("Waiting for approval…");
    poll();
  };
  $("request").addEventListener("click", async () => {
    $("request").disabled = true;
    const res = await call("request").catch(() => undefined);
    if (!res || !res.ok) {
      return reset(res && res.status === 429
        ? "Too many devices are waiting for approval. Try again in a few minutes."
        : "Access cannot be requested right now.");
    }
    state = await res.json();
    sessionStorage.setItem(key, JSON.stringify(state));
    waiting();
  });
  if (state) waiting();
})();`;

const csp = [
  "default-src 'none'",
  `script-src '${sha256(script)}'`,
  `style-src '${sha256(style)}'`,
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * The page shown to devices that are not approved yet: a button to request access, then the code
 * to approve with `nitro approve <code>`. It is static: nothing from the request, the project or
 * the Nitro version is in it.
 */
export function accessPage(opts: { accessURL: string; baseURL: string; status: number }) {
  const html = /* html */ `<!DOCTYPE html>
<html lang="en" data-access="${escapeAttr(opts.accessURL)}" data-base="${escapeAttr(opts.baseURL)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Development server</title>
<style>${style}</style>
</head>
<body>
<main>
<h1>This device is not approved</h1>
<p>This development server only answers trusted devices.</p>
<button id="request" type="button">Request access</button>
<div id="pending" hidden>
<p>On the computer running the server, approve this device with:</p>
<p><code>nitro approve &lt;code&gt;</code></p>
<div id="code"></div>
</div>
<p id="status" role="status"></p>
</main>
<script>${script}</script>
</body>
</html>`;
  return new Response(html, {
    status: opts.status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": csp,
      ...securityHeaders("device"),
    },
  });
}

/** A refused request: a short JSON or text body, with a hint on how to approve a client. */
export function forbiddenResponse(opts: { reason: string; json: boolean; message: string }) {
  const body = opts.json
    ? JSON.stringify({ error: "Forbidden", message: opts.message })
    : `Forbidden: ${opts.message}\n`;
  return new Response(body, {
    status: 403,
    headers: {
      "content-type": opts.json ? "application/json" : "text/plain; charset=utf-8",
      ...securityHeaders(opts.reason),
    },
  });
}

export function securityHeaders(reason: string): Record<string, string> {
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    [ACCESS_HEADER]: reason,
  };
}

function sha256(text: string) {
  return `sha256-${createHash("sha256").update(text).digest("base64")}`;
}

function escapeAttr(value: string) {
  return value.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);
}
