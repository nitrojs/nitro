/** Terminal notices about devices, throttled so that a flood of requests cannot flood the log. */
export class AccessNotices {
  #log: (message: string) => void;
  #last = new Map<string, number>();
  #windows = new Map<string, { start: number; count: number }>();

  constructor(log: (message: string) => void) {
    this.#log = log;
  }

  /**
   * Log once per `key` per `interval`, and 10 notices per minute and `channel` at most (access
   * codes have their own channel: blocked requests cannot use it up).
   *
   * @returns Whether the message was logged.
   */
  notify(key: string, message: string, opts: { interval?: number; channel?: string } = {}) {
    const now = Date.now();
    if ((this.#last.get(key) ?? -Infinity) + (opts.interval ?? 30_000) > now) {
      return false;
    }
    const channel = opts.channel || "default";
    let window = this.#windows.get(channel);
    if (!window || now - window.start > 60_000) {
      this.#windows.set(channel, (window = { start: now, count: 0 }));
    }
    if (++window.count > 10) {
      return false;
    }
    if (this.#last.size > 1000) {
      this.#last.clear();
    }
    this.#last.set(key, now);
    this.#log(message);
    return true;
  }
}

/**
 * Ask for attention in the terminal of the dev server: a bell (most terminals flag the tab or the
 * window) and a desktop notification where `OSC 9` is supported (iTerm2, WezTerm, Ghostty, kitty).
 * The text is fixed: nothing from the request is in it. Only written to an interactive terminal.
 */
export function ringTerminal(
  message: string,
  stream: { isTTY?: boolean; write: (data: string) => unknown } = process.stderr
): boolean {
  if (!stream.isTTY || process.env.TERM === "dumb") {
    return false;
  }
  stream.write(`\u0007\u001B]9;${printable(message, 80).replace(/;/g, ",")}\u0007`);
  return true;
}

/** Printable form of a value read from a request: no control characters, limited length. */
export function printable(value: string | undefined, max = 80): string {
  // eslint-disable-next-line no-control-regex
  const text = (value || "").replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A short text in a box, to stand out in the terminal. */
export function boxed(text: string): string {
  const line = "─".repeat(text.length + 6);
  return [`  ╭${line}╮`, `  │   ${text}   │`, `  ╰${line}╯`].join("\n");
}

/** Short description of a client from its user agent: `Safari, iPhone`, `okhttp/4.12`. */
export function describeClient(userAgent: string | undefined): string {
  const ua = userAgent || "";
  const browser = firstMatch(ua, BROWSERS);
  const platform = firstMatch(ua, PLATFORMS);
  if (browser && ua.startsWith("Mozilla/")) {
    return [browser, platform].filter(Boolean).join(", ");
  }
  return printable(ua.split(" ")[0], 40) || "unknown client";
}

// In order: most user agents also name the engines they are compatible with
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:A|iOS)?\//, "Edge"],
  [/\bOPR\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/(?:Chrome|Chromium|\bCriOS)\//, "Chrome"],
  [/\bSafari\//, "Safari"],
];

const PLATFORMS: [RegExp, string][] = [
  [/\biPhone\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\bAndroid\b/, "Android"],
  [/\bWindows\b/, "Windows"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bMacintosh\b/, "macOS"],
  [/\bLinux\b/, "Linux"],
];

function firstMatch(ua: string, list: [RegExp, string][]): string | undefined {
  return list.find(([re]) => re.test(ua))?.[1];
}
