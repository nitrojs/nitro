import { createHash } from "node:crypto";

/** Response header naming the reason a request was refused (for tests and debugging). */
export const ACCESS_HEADER = "x-dev-access";

/** Request header of the calls of the access page (any other origin needs a CORS preflight). */
export const PAGE_CALL_HEADER = "x-dev-access";
export const PAGE_SECRET_HEADER = "x-dev-access-secret";
export const PAGE_CODE_HEADER = "x-dev-access-code";
export const PAGE_IP_HEADER = "x-dev-access-ip";

const style = /* css */ `
:root{color-scheme:dark;background:#0a0a0a;color:#ededed;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:max(1.5rem,env(safe-area-inset-top)) max(1.5rem,env(safe-area-inset-right)) max(1.5rem,env(safe-area-inset-bottom)) max(1.5rem,env(safe-area-inset-left))}
main{width:100%;max-width:22rem;text-align:center}
.mark{display:inline-grid;place-items:center;width:3rem;height:3rem;margin-bottom:1.5rem;border:1px solid #2e2e2e;border-radius:.75rem;background:#111;color:#ededed}
h1{margin:0;font-size:1.25rem;font-weight:600;line-height:1.3;letter-spacing:-.015em;text-wrap:balance}
p{margin:.5rem 0 0;color:#a1a1a1;font-size:.875rem;text-wrap:pretty}
.steps{display:grid;grid-template-rows:auto minmax(3.25rem,auto);margin-top:2rem}
#request,#verify{grid-area:1/1}
#request{align-self:start}
#verify{display:flex;flex-direction:column;gap:1rem}
#request[hidden],#verify[hidden]{display:flex;visibility:hidden}
#verify p{margin:0;text-wrap:balance}
#code{width:100%;height:3.5rem;padding:0 0 0 .3em;border:1px solid #2e2e2e;border-radius:.5rem;background:#000;color:#ededed;font:500 1.5rem ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.3em;text-align:center;text-transform:uppercase;outline:none;transition:border-color .15s,box-shadow .15s}
#code::placeholder{color:#3d3d3d}
#code:hover{border-color:#454545}
#code:focus{border-color:#8f8f8f;box-shadow:0 0 0 3px rgba(255,255,255,.12)}
label{display:flex;align-items:center;justify-content:center;gap:.625rem;min-height:2.75rem;margin-top:-.5rem;color:#a1a1a1;font-size:.875rem;cursor:pointer;user-select:none}
#ip{width:1rem;height:1rem;margin:0;accent-color:#ededed;cursor:pointer}
#ip:focus-visible{outline:2px solid #8f8f8f;outline-offset:2px}
button{display:flex;align-items:center;justify-content:center;gap:.5rem;width:100%;height:2.75rem;padding:0 1rem;border:0;border-radius:.5rem;background:#ededed;color:#0a0a0a;font:inherit;font-weight:500;cursor:pointer;transition:background-color .15s,opacity .15s}
button:hover{background:#fff}
button:focus-visible{outline:none;box-shadow:0 0 0 2px #0a0a0a,0 0 0 4px #8f8f8f}
button:disabled{opacity:.6;cursor:default}
button:disabled::before{content:"";width:.875rem;height:.875rem;border:2px solid;border-right-color:transparent;border-radius:50%;animation:spin .7s linear infinite}
#status{grid-area:2/1;margin:0;padding-top:1rem;color:#ededed;text-wrap:balance}
#status:empty{padding:0}
.steps:has(#verify[hidden]) #status{grid-area:1/1;padding-top:3.75rem}
@keyframes spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}button:disabled::before{display:none}}`;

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
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0a0a0a">
<meta name="color-scheme" content="dark">
<title>Development server</title>
<style>${style}</style>
</head>
<body>
<main>
<div class="mark" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/></svg></div>
<h1>This development server is protected</h1>
<p>Only approved devices can open it.</p>
<div class="steps">
<button id="request" type="button">Request access</button>
<form id="verify" hidden>
<p id="hint">Type the access code shown in the terminal of the development server.</p>
<input id="code" type="text" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" maxlength="9" placeholder="XXX-XXX" aria-label="Access code" aria-describedby="hint" required>
<label><input id="ip" type="checkbox"> Also allow other apps on this device</label>
<button id="submit" type="submit">Continue</button>
</form>
<p id="status" role="status"></p>
</div>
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
export function forbiddenResponse(opts: {
  reason: string;
  json: boolean;
  message: string;
  hint?: string[];
}) {
  const body = opts.json
    ? JSON.stringify({ error: "Forbidden", message: opts.message, hint: opts.hint })
    : [`Forbidden: ${opts.message}`, ...(opts.hint?.length ? ["", ...opts.hint] : []), ""].join(
        "\n"
      );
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
