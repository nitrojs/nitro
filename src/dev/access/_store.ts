import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "pathe";

/**
 * Per-user state directory of the dev server of a project, outside the project (the dev server
 * serves project files): approved devices, the token of `nitro fetch` and the dev worker secret.
 */
export function resolveStateDir(rootDir: string): string {
  const base =
    process.env.XDG_STATE_HOME ||
    (process.platform === "win32" && process.env.LOCALAPPDATA) ||
    join(homedir(), ".local/state");
  return join(base, "nitro/dev", hashSecret(resolve(rootDir)).slice(0, 16));
}

export async function readStateFile<T>(dir: string, name: string): Promise<T | undefined> {
  return readFile(join(dir, name), "utf8").then(
    (contents) => JSON.parse(contents) as T,
    () => undefined
  );
}

/** Write a file only the current user can read, atomically. */
export async function writeStateFile(dir: string, name: string, data: unknown): Promise<void> {
  await ensureStateDir(dir);
  const path = join(dir, name);
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function ensureStateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
}

/** A random 256-bit secret (base64url). */
export function randomSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** SHA-256 of a secret, as stored. */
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
