import { createHash } from "node:crypto";

/** Response header naming the reason a request was refused (for tests and debugging). */
export const ACCESS_HEADER = "x-dev-access";

const style = /* css */ `
:root{color-scheme:dark;background:#0a0a0a;color:#ededed;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:max(1.5rem,env(safe-area-inset-top)) max(1.5rem,env(safe-area-inset-right)) max(1.5rem,env(safe-area-inset-bottom)) max(1.5rem,env(safe-area-inset-left))}
main{width:100%;max-width:22rem;text-align:center}
.mark{display:inline-grid;place-items:center;width:3rem;height:3rem;margin-bottom:1.5rem;border:1px solid #2e2e2e;border-radius:.75rem;background:#111;color:#ededed}
h1{margin:0;font-size:1.25rem;font-weight:600;line-height:1.3;letter-spacing:-.015em;text-wrap:balance}
p{margin:.5rem 0 0;color:#a1a1a1;font-size:.875rem;text-wrap:pretty}
form,.done{display:flex;flex-direction:column;gap:1rem;margin-top:2rem}
form p{margin:0;text-wrap:balance}
#code{width:100%;height:3.5rem;padding:0 0 0 .3em;border:1px solid #2e2e2e;border-radius:.5rem;background:#000;color:#ededed;font:500 1.5rem ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.3em;text-align:center;text-transform:uppercase;outline:none;transition:border-color .15s,box-shadow .15s}
#code::placeholder{color:#3d3d3d}
#code:hover{border-color:#454545}
#code:focus{border-color:#8f8f8f;box-shadow:0 0 0 3px rgba(255,255,255,.12)}
label{display:flex;align-items:center;justify-content:center;gap:.625rem;min-height:2.75rem;margin-top:-.5rem;color:#a1a1a1;font-size:.875rem;cursor:pointer;user-select:none}
#ip{width:1rem;height:1rem;margin:0;accent-color:#ededed;cursor:pointer}
#ip:focus-visible{outline:2px solid #8f8f8f;outline-offset:2px}
button,.button{display:flex;align-items:center;justify-content:center;width:100%;height:2.75rem;padding:0 1rem;border:0;border-radius:.5rem;background:#ededed;color:#0a0a0a;font:inherit;font-weight:500;text-decoration:none;cursor:pointer;transition:background-color .15s}
button:hover,.button:hover{background:#fff}
button:focus-visible,.button:focus-visible{outline:none;box-shadow:0 0 0 2px #0a0a0a,0 0 0 4px #8f8f8f}
#status{margin:1rem 0 0;color:#ededed;text-wrap:balance}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}`;

const csp = [
  "default-src 'none'",
  `style-src '${sha256(style)}'`,
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

export interface AccessPageOptions {
  accessURL: string;
  status: number;
  /**
   * - `request` (default): a button to request access.
   * - `verify`: a field for the code shown in the terminal of the dev server.
   * - `done`: approved, with a message to read before going on to `location`.
   */
  step?: "request" | "verify" | "done";
  /** Secret of the access request (`verify`). */
  secret?: string;
  message?: string;
  /** Path to open once approved. */
  returnTo?: string;
  /** Address of the client, when it can ask to have it approved too. */
  ip?: string;
  /** The option to approve the address is checked. */
  approveIP?: boolean;
  location?: string;
  headers?: Record<string, string>;
}

/**
 * The page shown to clients that are not approved yet. It works without scripts: its forms post
 * to the access route, which answers with the next step. Nothing from the project or the
 * framework is in it.
 */
export function accessPage(opts: AccessPageOptions) {
  const action = escapeHTML(opts.accessURL);
  const back = opts.returnTo
    ? `<input type="hidden" name="return" value="${escapeHTML(opts.returnTo)}">`
    : "";
  const approveIP = opts.approveIP ? '<input type="hidden" name="ip" value="1">' : "";
  const steps = {
    request: /* html */ `<form method="post" action="${action}">
<input type="hidden" name="action" value="request">${back}${approveIP}
<button type="submit">Request access</button>
</form>`,
    verify: /* html */ `<form method="post" action="${action}" autocomplete="off">
<input type="hidden" name="action" value="verify">
<input type="hidden" name="secret" value="${escapeHTML(opts.secret || "")}">${back}
<p id="hint">Type the access code shown in the terminal of the development server.</p>
<input id="code" name="code" type="text" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" maxlength="4" placeholder="XXXX" aria-label="Access code" aria-describedby="hint" required autofocus>
<label><input id="ip" name="ip" value="1" type="checkbox"${opts.approveIP ? " checked" : ""}> Also allow any request from ${escapeHTML(opts.ip || "this address")}</label>
<button type="submit">Continue</button>
</form>`,
    done: /* html */ `<div class="done"><a class="button" href="${escapeHTML(opts.location || "/")}">Continue</a></div>`,
  };
  const html = /* html */ `<!DOCTYPE html>
<html lang="en">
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
${steps[opts.step || "request"]}
${opts.message ? `<p id="status" role="status">${escapeHTML(opts.message)}</p>` : ""}
</main>
</body>
</html>`;
  return new Response(html, {
    status: opts.status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": csp,
      ...securityHeaders("device"),
      ...opts.headers,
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
    "referrer-policy": "same-origin",
    [ACCESS_HEADER]: reason,
  };
}

function sha256(text: string) {
  return `sha256-${createHash("sha256").update(text).digest("base64")}`;
}

function escapeHTML(value: string) {
  return value.replace(/[&"'<>]/g, (c) => `&#${c.charCodeAt(0)};`);
}
