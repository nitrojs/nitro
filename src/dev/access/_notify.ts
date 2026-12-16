/** Terminal notices about devices, throttled so that a flood of requests cannot flood the log. */
export class AccessNotices {
  #log: (message: string) => void;
  #last = new Map<string, number>();
  #window = { start: 0, count: 0 };

  constructor(log: (message: string) => void) {
    this.#log = log;
  }

  /** Log once per `key` per `interval`, and 10 notices per minute at most. */
  notify(key: string, message: string, interval = 30_000) {
    const now = Date.now();
    if ((this.#last.get(key) ?? -Infinity) + interval > now) {
      return;
    }
    if (now - this.#window.start > 60_000) {
      this.#window = { start: now, count: 0 };
    }
    if (++this.#window.count > 10) {
      return;
    }
    if (this.#last.size > 1000) {
      this.#last.clear();
    }
    this.#last.set(key, now);
    this.#log(message);
  }
}

/** Printable form of a value read from a request: no control characters, limited length. */
export function printable(value: string | undefined, max = 80): string {
  // eslint-disable-next-line no-control-regex
  const text = (value || "").replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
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
  [/\b(?:Chrome|CriOS)\//, "Chrome"],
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
