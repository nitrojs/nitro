import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "pathe";
import { normalizeIP } from "./_ip.ts";

/**
 * Approvals of the dev server of a project: one file per grant, named by its kind and the SHA-256
 * of its secret (or of the IP address). The bundler's dev server may serve this directory, so it
 * holds no secret: only hashes, expiry times and the addresses of IP grants. Writing to it is
 * what proves local access (`nitro approve`, `nitro fetch`, `nitro task`).
 */
export const ACCESS_DIR = "node_modules/.nitro/dev-access";

/**
 * - `session`: a browser approved with an access code (cookie).
 * - `token`: a client approved with `nitro approve --token` (header).
 * - `ip`: an IP address (`nitro approve --ip`, or an option of the access page).
 * - `local`: a short-lived token of `nitro fetch` and `nitro task`, trusted like the local machine.
 */
export type GrantKind = "session" | "token" | "ip" | "local";

export interface Grant {
  kind: GrantKind;
  /** SHA-256 of the secret or IP address. */
  hash: string;
  expires: number;
  ip?: string;
}

const GRANT_FILE_RE = /^(session|token|ip|local)-([\da-f]{64})\.json$/;

export function accessDir(rootDir: string): string {
  return join(rootDir, ACCESS_DIR);
}

/** Write a grant (atomically: dev servers never read a partial file). */
export async function writeGrant(dir: string, grant: Grant): Promise<void> {
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${randomBytes(8).toString("hex")}`);
  const data =
    grant.kind === "ip" ? { expires: grant.expires, ip: grant.ip } : { expires: grant.expires };
  try {
    await writeFile(tmp, JSON.stringify(data));
    await rename(tmp, join(dir, `${grant.kind}-${grant.hash}.json`));
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

/** A valid, unexpired grant, if its file exists. `hash` must be a hash (never client input). */
export async function readGrant(
  dir: string,
  kind: GrantKind,
  hash: string
): Promise<Grant | undefined> {
  const text = await readFile(join(dir, `${kind}-${hash}.json`), "utf8").catch(() => undefined);
  return text === undefined ? undefined : parseGrant(kind, hash, text);
}

/** Every valid grant of the directory. Expired and malformed files are removed. */
export async function readGrants(dir: string): Promise<Grant[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const grants: Grant[] = [];
  await Promise.all(
    names.map(async (name) => {
      const match = GRANT_FILE_RE.exec(name);
      if (!match) {
        return;
      }
      const text = await readFile(join(dir, name), "utf8").catch(() => undefined);
      const grant = text && parseGrant(match[1] as GrantKind, match[2]!, text);
      if (grant) {
        grants.push(grant);
      } else if (text !== undefined) {
        await rm(join(dir, name), { force: true }).catch(() => {});
      }
    })
  );
  return grants;
}

/** Remove a grant, if its file exists. */
export async function removeGrant(dir: string, kind: GrantKind, hash: string): Promise<void> {
  await rm(join(dir, `${kind}-${hash}.json`), { force: true });
}

/** Remove grants (all but `local` ones by default). @returns How many were removed. */
export async function removeGrants(
  dir: string,
  filter: (kind: GrantKind) => boolean = (kind) => kind !== "local"
): Promise<number> {
  const names = await readdir(dir).catch((error) => {
    if (error?.code === "ENOENT") {
      return [] as string[];
    }
    throw error;
  });
  const removed = names.filter((name) => {
    const kind = GRANT_FILE_RE.exec(name)?.[1] as GrantKind | undefined;
    return kind && filter(kind);
  });
  await Promise.all(removed.map((name) => rm(join(dir, name), { force: true })));
  return removed.length;
}

/**
 * A token that the dev server trusts like the local machine, for one request of `nitro fetch` or
 * `nitro task`. Only its hash is written; `release()` removes it.
 */
export async function createLocalToken(dir: string, ttl = 60_000) {
  const token = randomSecret();
  const grant: Grant = { kind: "local", hash: hashSecret(token), expires: Date.now() + ttl };
  await writeGrant(dir, grant);
  return {
    token,
    release: () => rm(join(dir, `local-${grant.hash}.json`), { force: true }).catch(() => {}),
  };
}

/** A random 256-bit secret (base64url). */
export function randomSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** SHA-256 of a secret (hex), as stored. */
export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Compares two secrets in constant time (whatever their lengths). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest()
  );
}

function parseGrant(kind: GrantKind, hash: string, text: string): Grant | undefined {
  let data: { expires?: unknown; ip?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    return;
  }
  const expires = data?.expires;
  if (typeof expires !== "number" || !(expires > Date.now())) {
    return;
  }
  if (kind !== "ip") {
    return { kind, hash, expires };
  }
  const ip = typeof data.ip === "string" ? normalizeIP(data.ip) : undefined;
  if (ip && ip === data.ip && hashSecret(ip) === hash) {
    return { kind, hash, expires, ip };
  }
}
