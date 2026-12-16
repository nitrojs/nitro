import { consola } from "consola";
import { hashSecret, randomSecret, readStateFile, writeStateFile } from "./_store.ts";

/** Approved devices are remembered for a fixed 24 hours. */
export const GRANT_TTL = 24 * 60 * 60_000;

const GRANTS_FILE = "grants.json";

export type GrantKind = "session" | "token" | "ip";

export interface Grant {
  kind: GrantKind;
  /** SHA-256 of the session cookie or token, or the IP address. */
  key: string;
  expires: number;
  label?: string;
}

/**
 * Devices approved with `nitro approve`, kept in the state directory (secrets as hashes only).
 * Connections of a device are tracked, so that revoking it closes them.
 */
export class Grants {
  #dir: string;
  #grants = new Map<string, Grant>();
  #connections = new Map<string, Set<() => void>>();
  #saving: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    this.#dir = dir;
  }

  async load(): Promise<void> {
    const stored = await readStateFile<Grant[]>(this.#dir, GRANTS_FILE);
    const now = Date.now();
    for (const grant of Array.isArray(stored) ? stored : []) {
      if (grant?.key && grant.expires > now && ["session", "token", "ip"].includes(grant.kind)) {
        this.#grants.set(`${grant.kind}:${grant.key}`, grant);
      }
    }
  }

  /** The grant of a session cookie, token or IP address, if it is valid. */
  find(kind: GrantKind, value: string): Grant | undefined {
    const key = kind === "ip" ? value : hashSecret(value);
    const grant = this.#grants.get(`${kind}:${key}`);
    if (grant && grant.expires > Date.now()) {
      return grant;
    }
  }

  /** Approve a device: a new session cookie or token (returned once), or its IP address. */
  add(kind: GrantKind, opts: { ip?: string; label?: string } = {}): string {
    const secret = kind === "ip" ? opts.ip! : randomSecret();
    const key = kind === "ip" ? secret : hashSecret(secret);
    const grant: Grant = { kind, key, expires: Date.now() + GRANT_TTL, label: opts.label };
    this.#grants.set(`${kind}:${key}`, grant);
    this.#save();
    return secret;
  }

  /** Revoke every device and close its connections. */
  reset(): number {
    const count = this.#grants.size;
    for (const grant of [...this.#grants.values()]) {
      this.#revoke(grant);
    }
    this.#save();
    return count;
  }

  /** Revoke expired grants and close their connections. */
  sweep() {
    const now = Date.now();
    let changed = false;
    for (const grant of [...this.#grants.values()]) {
      if (grant.expires <= now) {
        this.#revoke(grant);
        changed = true;
      }
    }
    if (changed) {
      this.#save();
    }
  }

  /** Close the connection when the grant it was accepted with is revoked. */
  track(grant: Grant, close: () => void): () => void {
    const id = `${grant.kind}:${grant.key}`;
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

  #revoke(grant: Grant) {
    const id = `${grant.kind}:${grant.key}`;
    this.#grants.delete(id);
    const connections = this.#connections.get(id);
    this.#connections.delete(id);
    for (const close of connections || []) {
      try {
        close();
      } catch {}
    }
  }

  #save() {
    const grants = [...this.#grants.values()];
    this.#saving = this.#saving
      .then(() => writeStateFile(this.#dir, GRANTS_FILE, grants))
      .catch((error) => {
        consola.warn(`Failed to save approved devices: ${error?.message || error}`);
      });
  }

  flush(): Promise<void> {
    return this.#saving;
  }
}
