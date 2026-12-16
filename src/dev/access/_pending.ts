import { randomInt } from "node:crypto";
import { hashSecret, randomSecret } from "./_store.ts";

/** How long a device has to be approved after it requested access. */
export const PENDING_TTL = 5 * 60_000;

const MAX_PENDING = 20;
const MAX_PENDING_PER_IP = 3;

// No 0/O, 1/I/L: read on a phone, typed in a terminal
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;

export interface PendingRequest {
  code: string;
  ip: string;
  /** Short description of the device (browser, platform). */
  label: string;
  expires: number;
  /** Session token, once approved (handed to the device on its next poll). */
  session?: string;
}

/** Access requests of devices, waiting for `nitro approve <code>`. */
export class PendingRequests {
  #bySecret = new Map<string, PendingRequest>();
  #byCode = new Map<string, PendingRequest>();

  get size(): number {
    this.#prune();
    return this.#bySecret.size;
  }

  /**
   * Create a request. The device keeps the secret to collect its session once approved, and shows
   * the code for the developer to type.
   *
   * @returns `undefined` when too many requests are pending (they are never evicted).
   */
  create(ip: string, label: string): { code: string; secret: string } | undefined {
    this.#prune();
    const fromIP = [...this.#bySecret.values()].filter((p) => p.ip === ip).length;
    if (this.#bySecret.size >= MAX_PENDING || fromIP >= MAX_PENDING_PER_IP) {
      return;
    }
    let code: string;
    do {
      code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(31)]).join("");
    } while (this.#byCode.has(code));
    const secret = randomSecret();
    const request: PendingRequest = { code, ip, label, expires: Date.now() + PENDING_TTL };
    this.#bySecret.set(hashSecret(secret), request);
    this.#byCode.set(code, request);
    return { code, secret };
  }

  /** The request of a device, by the secret it was given. */
  get(secret: string): PendingRequest | undefined {
    this.#prune();
    return this.#bySecret.get(hashSecret(secret));
  }

  /** The request a code was shown for, if it is still pending. */
  byCode(code: string): PendingRequest | undefined {
    this.#prune();
    const request = this.#byCode.get(normalizeCode(code));
    return request && !request.session ? request : undefined;
  }

  delete(secret: string) {
    const hash = hashSecret(secret);
    const request = this.#bySecret.get(hash);
    if (request) {
      this.#bySecret.delete(hash);
      this.#byCode.delete(request.code);
    }
  }

  clear() {
    this.#bySecret.clear();
    this.#byCode.clear();
  }

  #prune() {
    const now = Date.now();
    for (const [hash, request] of this.#bySecret) {
      if (request.expires <= now) {
        this.#bySecret.delete(hash);
        this.#byCode.delete(request.code);
      }
    }
  }
}

/** Codes are typed by hand: case and separators do not matter. */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
