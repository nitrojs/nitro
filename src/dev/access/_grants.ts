import { type Grant, type GrantKind, hashSecret, randomSecret } from "./_store.ts";
import { readGrant, readGrants, writeGrant } from "./_store.ts";

export type { Grant, GrantKind } from "./_store.ts";

/** Approved devices are remembered for a fixed 24 hours. */
export const GRANT_TTL = 24 * 60 * 60_000;

/** How often grants are read again (revocations and expiry close connections within it). */
const SYNC_INTERVAL = 2000;

/**
 * Grants of the access directory, cached in memory. A credential missing from the cache is looked
 * up in its file (a token just created by `nitro approve`), and the directory is read again every
 * 2 seconds: grants removed by `nitro approve --reset` or expired close their connections.
 */
export class Grants {
  #dir: string;
  #log: (message: string) => void;
  #grants = new Map<string, Grant>();
  /** Sessions kept in memory only, when the directory cannot be written. */
  #memory = new Map<string, Grant>();
  #connections = new Map<string, Set<() => void>>();
  #timer?: ReturnType<typeof setInterval>;
  #warned = false;
  ready: Promise<void>;

  constructor(dir: string, log: (message: string) => void) {
    this.#dir = dir;
    this.#log = log;
    this.ready = this.sync();
    this.#timer = setInterval(() => this.sync(), SYNC_INTERVAL);
    this.#timer.unref?.();
  }

  /**
   * The grant of a session cookie, token or IP address, if it is valid. Local tokens of the CLI
   * are always read from their file (they are removed after their request).
   */
  async find(kind: GrantKind, value: string): Promise<Grant | undefined> {
    const hash = hashSecret(value);
    const id = `${kind}:${hash}`;
    const cached = kind === "local" ? undefined : this.#grants.get(id) || this.#memory.get(id);
    if (cached) {
      return cached.expires > Date.now() ? cached : undefined;
    }
    const grant = await readGrant(this.#dir, kind, hash);
    if (grant && kind !== "local") {
      this.#grants.set(id, grant);
    }
    return grant;
  }

  /** Approve a session (returns its secret) or an IP address. */
  async add(kind: "session" | "ip", ip?: string): Promise<string> {
    const secret = kind === "ip" ? ip! : randomSecret();
    const grant: Grant = { kind, hash: hashSecret(secret), expires: Date.now() + GRANT_TTL, ip };
    const id = `${kind}:${grant.hash}`;
    try {
      await writeGrant(this.#dir, grant);
      this.#grants.set(id, grant);
    } catch (error) {
      if (kind !== "session") {
        throw error;
      }
      this.#memory.set(id, grant);
      if (!this.#warned) {
        this.#warned = true;
        this.#log(
          `Cannot write to \`${this.#dir}\` (${(error as Error)?.message}): approved browsers are kept in memory until the dev server stops.`
        );
      }
    }
    return secret;
  }

  /** Read the directory again, and close the connections of grants that are gone or expired. */
  async sync(): Promise<void> {
    const grants = await readGrants(this.#dir);
    const next = new Map(grants.map((grant) => [`${grant.kind}:${grant.hash}`, grant]));
    const now = Date.now();
    for (const [id, grant] of this.#memory) {
      if (grant.expires <= now) {
        this.#memory.delete(id);
      }
    }
    this.#grants = next;
    for (const id of this.#connections.keys()) {
      if (!next.has(id) && !this.#memory.has(id)) {
        this.#revoke(id);
      }
    }
  }

  /** Close the connection when the grant it was accepted with is revoked. */
  track(grant: Grant, close: () => void): () => void {
    const id = `${grant.kind}:${grant.hash}`;
    let set = this.#connections.get(id);
    if (!set) {
      this.#connections.set(id, (set = new Set()));
    }
    set.add(close);
    return () => {
      set.delete(close);
      if (set.size === 0 && this.#connections.get(id) === set) {
        this.#connections.delete(id);
      }
    };
  }

  close() {
    clearInterval(this.#timer);
  }

  #revoke(id: string) {
    const connections = this.#connections.get(id);
    this.#connections.delete(id);
    for (const close of connections || []) {
      try {
        close();
      } catch {}
    }
  }
}
