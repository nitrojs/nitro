import { createHash } from "node:crypto";

/** Response header naming the reason a request was refused (for tests and debugging). */
export const ACCESS_HEADER = "x-dev-access";

/** Request header of the calls of the access page (any other origin needs a CORS preflight). */
export const PAGE_CALL_HEADER = "x-dev-access";
export const PAGE_SECRET_HEADER = "x-dev-access-secret";
export const PAGE_CODE_HEADER = "x-dev-access-code";
export const PAGE_IP_HEADER = "x-dev-access-ip";

const style = /* css */ `
:root{color-scheme:light dark;font-family:system-ui,sans-serif}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:Canvas;color:CanvasText}
main{max-width:28rem;padding:2rem;text-align:center;line-height:1.5}
h1{font-size:1.4rem;margin:0 0 .5rem}
p{margin:.5rem 0;opacity:.85}
button{font:inherit;padding:.6rem 1.4rem;margin-top:1rem;border-radius:.5rem;border:1px solid;cursor:pointer}
input[type=text]{font:700 1.8rem ui-monospace,monospace;letter-spacing:.2rem;width:10ch;text-align:center;text-transform:uppercase;margin:1rem 0 .5rem;padding:.3rem}
label{display:block;margin:.5rem 0}
[hidden]{display:none}`;

const script = /* js */ `
(() => {
  const root = document.documentElement;
  const url = root.dataset.access;
  const $ = (id) => document.getElementById(id);
  const key = "dev-access";
  let secret = sessionStorage.getItem(key);
  const show = (text) => ($("status").textContent = text);
  const call = (kind, headers) =>
    fetch(url, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: { "x-dev-access": kind, "x-dev-access-secret": secret || "", ...headers },
    });
  const read = (res) => (res ? res.json().catch(() => ({})) : Promise.resolve({}));
  const step = (verify) => {
    $("request").hidden = verify;
    $("verify").hidden = !verify;
    if (verify) $("code").focus();
  };
  const reset = (text) => {
    sessionStorage.removeItem(key);
    secret = null;
    step(false);
    $("request").disabled = false;
    show(text);
  };
  $("request").addEventListener("click", async () => {
    $("request").disabled = true;
    const res = await call("request").catch(() => undefined);
    const data = await read(res);
    if (!res || !res.ok) return reset(data.message || "Access cannot be requested right now.");
    secret = data.secret;
    sessionStorage.setItem(key, secret);
    step(true);
    show("");
  });
  $("verify").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("submit").disabled = true;
    const res = await call("verify", {
      "x-dev-access-code": $("code").value.replace(/[^a-z0-9]/gi, ""),
      "x-dev-access-ip": $("ip").checked ? "1" : "0",
    }).catch(() => undefined);
    $("submit").disabled = false;
    const data = await read(res);
    if (res && res.ok) {
      sessionStorage.removeItem(key);
      if (data.message && data.message !== "Approved.") {
        show(data.message);
        await new Promise((r) => setTimeout(r, 4000));
      }
      if (location.pathname !== url) return location.reload();
      const back = new URLSearchParams(location.search).get("return");
      const safe =
        back &&
        /^\\/(?!\\/)[^\\\\\\u0000-\\u001F\\u007F]*$/.test(back) &&
        new URL(back, location.origin).origin === location.origin;
      return location.replace(safe ? back : root.dataset.base);
    }
    const text = data.message || "The code cannot be checked right now.";
    if (!res || res.status === 410 || data.remaining === 0) return reset(text);
    $("code").value = "";
    $("code").focus();
    show(text);
  });
  if (secret) step(true);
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
 * The page shown to clients that are not approved yet: a button to request access, then a field
 * for the code shown in the terminal of the dev server. It is static: nothing from the request,
 * the project or the framework is in it.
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
<h1>This development server is protected</h1>
<p>Only approved devices can open it.</p>
<button id="request" type="button">Request access</button>
<form id="verify" hidden>
<p>Type the access code shown in the terminal of the development server.</p>
<input id="code" type="text" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="9" aria-label="Access code" required>
<label><input id="ip" type="checkbox"> Also allow other apps on this device</label>
<button id="submit" type="submit">Continue</button>
</form>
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
