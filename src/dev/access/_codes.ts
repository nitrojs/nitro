import { randomInt } from "node:crypto";
import { hashSecret, randomSecret, safeEqual } from "./_store.ts";

/** How long an access code is valid. */
export const CODE_TTL = 5 * 60_000;
/** Wrong codes that end a request. */
export const MAX_TRIES = 5;
/** Wrong codes, across all requests and clients, that pause access codes (per hour). */
export const MAX_FAILURES = 30;
const FAILURE_WINDOW = 60 * 60_000;

/** Letters and digits that cannot be mistaken for one another (no 0/O, 1/I/L). */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;

const MAX_PENDING = 20;
const MAX_PENDING_PER_IP = 3;

export interface CodeRequest {
  code: string;
  ip: string;
  /** Short description of the device (browser, platform). */
  label: string;
  expires: number;
  tries: number;
}

export type VerifyResult =
  | { status: "approved"; request: CodeRequest }
  | { status: "wrong"; remaining: number; paused: boolean }
  | { status: "unknown" | "paused" };

/**
 * Access requests of browsers. A request gets a 6-character code, shown in the terminal of the dev
 * server only, and a secret kept by the browser: the code is only accepted with that secret. Each
 * request has 5 tries, and 30 wrong codes per hour (whatever the request or client) pause codes.
 */
export class AccessCodes {
  #requests = new Map<string, CodeRequest>();
  #failures: number[] = [];

  /** Whether wrong codes paused access codes, and until when. */
  pausedUntil(): number | undefined {
    const now = Date.now();
    this.#failures = this.#failures.filter((time) => time + FAILURE_WINDOW > now);
    if (this.#failures.length >= MAX_FAILURES) {
      return this.#failures[0]! + FAILURE_WINDOW;
    }
  }

  /** @returns `undefined` when codes are paused or too many requests are pending. */
  create(ip: string, label: string): { secret: string; request: CodeRequest } | undefined {
    this.#prune();
    const fromIP = [...this.#requests.values()].filter((r) => r.ip === ip).length;
    if (this.pausedUntil() || this.#requests.size >= MAX_PENDING || fromIP >= MAX_PENDING_PER_IP) {
      return;
    }
    const secret = randomSecret();
    const code = Array.from(
      { length: CODE_LENGTH },
      () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    ).join("");
    const request: CodeRequest = { code, ip, label, expires: Date.now() + CODE_TTL, tries: 0 };
    this.#requests.set(hashSecret(secret), request);
    return { secret, request };
  }

  /** Check a code typed for the request of `secret`. Tries are counted before comparing. */
  verify(secret: string, code: string): VerifyResult {
    this.#prune();
    const hash = hashSecret(secret);
    const request = this.#requests.get(hash);
    if (!request) {
      return { status: "unknown" };
    }
    if (this.pausedUntil()) {
      return { status: "paused" };
    }
    request.tries++;
    if (safeEqual(normalizeCode(code), request.code)) {
      this.#requests.delete(hash);
      return { status: "approved", request };
    }
    this.#failures.push(Date.now());
    if (request.tries >= MAX_TRIES) {
      this.#requests.delete(hash);
    }
    const paused = this.#failures.length === MAX_FAILURES;
    return { status: "wrong", remaining: MAX_TRIES - request.tries, paused };
  }

  delete(secret: string) {
    this.#requests.delete(hashSecret(secret));
  }

  #prune() {
    const now = Date.now();
    for (const [hash, request] of this.#requests) {
      if (request.expires <= now) {
        this.#requests.delete(hash);
      }
    }
  }
}

const codesKey = Symbol.for("nitro.dev.accessCodes");

/**
 * The access codes of a project, for the life of the process: a config reload or a bundler
 * restart (which create a new dev server) keep the pending requests and the wrong-code count.
 */
export function useAccessCodes(rootDir: string): AccessCodes {
  const store = ((globalThis as Record<symbol, Map<string, AccessCodes>>)[codesKey] ??= new Map());
  let codes = store.get(rootDir);
  if (!codes) {
    store.set(rootDir, (codes = new AccessCodes()));
  }
  return codes;
}

/** `K7F2QD` → `K7F-2QD`. */
export function formatCode(code: string): string {
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}

/** A typed code: case-insensitive, without spaces and dashes. */
export function normalizeCode(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase();
}
