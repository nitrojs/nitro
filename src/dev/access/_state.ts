import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { Grants } from "./_grants.ts";
import { type ApproveCommand, type ApproveResult, watchApproveCommands } from "./_inbox.ts";
import { isLoopbackIP, isPrivateIP, normalizeIP } from "./_ip.ts";
import { AccessNotices } from "./_notify.ts";
import { PendingRequests } from "./_pending.ts";
import { hashSecret, randomSecret, resolveStateDir, writeStateFile } from "./_store.ts";

/** State file read by `nitro fetch`: the dev server process and its local token. */
export const SERVER_FILE = "server.json";

export interface ServerStateFile {
  pid: number;
  token: string;
}

/**
 * Access state of the dev server of a project, shared by the servers of the process (a Vite
 * restart creates the new server before it closes the old one, and pending requests survive it).
 */
export interface AccessState {
  dir: string;
  /** Name of the session cookie (per project: cookies are shared by the ports of a host). */
  cookieName: string;
  /** Token of `nitro fetch`, which counts as the local machine. */
  localToken: string;
  pending: PendingRequests;
  grants: Grants;
  notices: AccessNotices;
  ready: Promise<void>;
  release: () => void;
}

const states = new Map<string, AccessState & { refs: number; close: () => void }>();

export function useAccessState(rootDir: string, log: (message: string) => void): AccessState {
  const existing = states.get(rootDir);
  if (existing) {
    existing.refs++;
    return existing;
  }
  const dir = resolveStateDir(rootDir);
  const localToken = randomSecret();
  const grants = new Grants(dir);
  const pending = new PendingRequests();
  const notices = new AccessNotices(log);
  const ready = Promise.all([
    grants.load(),
    writeStateFile(dir, SERVER_FILE, { pid: process.pid, token: localToken }),
  ]).then(
    () => {},
    (error) => log(`Could not prepare the dev server state directory: ${error?.message || error}`)
  );
  const stopInbox = watchApproveCommands(
    dir,
    (command) => handleApproveCommand(command, { grants, pending, log }),
    { poll: () => pending.size > 0, onError: (error) => log(String(error)) }
  );
  const sweep = setInterval(() => grants.sweep(), 60_000);
  sweep.unref?.();
  const state = {
    dir,
    cookieName: `nitro_dev_${hashSecret(rootDir).slice(0, 8)}`,
    localToken,
    pending,
    grants,
    notices,
    ready,
    refs: 1,
    close: () => {
      stopInbox();
      clearInterval(sweep);
    },
    release: () => {
      if (--state.refs <= 0 && states.get(rootDir) === state) {
        states.delete(rootDir);
        state.close();
      }
    },
  };
  states.set(rootDir, state);
  return state;
}

async function handleApproveCommand(
  command: ApproveCommand,
  ctx: { grants: Grants; pending: PendingRequests; log: (message: string) => void }
): Promise<ApproveResult> {
  const { grants, pending, log } = ctx;
  let result: ApproveResult;
  switch (command?.action) {
    case "code": {
      const request = pending.byCode(String(command.code || ""));
      if (!request) {
        return {
          ok: false,
          message: "No device is waiting with this code (codes expire after 5 minutes).",
        };
      }
      request.session = grants.add("session", { label: `${request.ip} (${request.label})` });
      result = { ok: true, message: `Approved ${request.ip} (${request.label}) for 24 hours.` };
      if (command.ip) {
        const refused = await refuseIPGrant(request.ip);
        if (refused) {
          result.message += ` Its IP address was not approved: ${refused}`;
        } else {
          grants.add("ip", { ip: request.ip, label: request.label });
          result.message += ` Apps on this device can connect from ${request.ip} too.`;
        }
      }
      break;
    }
    case "ip": {
      const ip = normalizeIP(String(command.ip || ""));
      const refused = ip ? await refuseIPGrant(ip) : "it is not an IP address.";
      if (refused || !ip) {
        return { ok: false, message: `Cannot approve ${command.ip}: ${refused}` };
      }
      grants.add("ip", { ip, label: "nitro approve --ip" });
      result = { ok: true, message: `Approved ${ip} for 24 hours.` };
      break;
    }
    case "token": {
      const token = grants.add("token", { label: "nitro approve --token" });
      result = { ok: true, message: "Created a device token, valid for 24 hours.", token };
      break;
    }
    case "reset": {
      const count = grants.reset();
      pending.clear();
      result = { ok: true, message: `Revoked ${count} approval${count === 1 ? "" : "s"}.` };
      break;
    }
    default: {
      return { ok: false, message: "Unknown command." };
    }
  }
  log(result.message);
  return result;
}

/**
 * Why an address cannot be approved by `nitro approve`, if it cannot: addresses that many clients
 * share. `trustedIPs` in the config can still allow them.
 */
async function refuseIPGrant(ip: string): Promise<string | undefined> {
  if (!isIP(ip)) {
    return "it is not an IP address.";
  }
  if (isLoopbackIP(ip)) {
    return "every proxy and tunnel on this machine connects from it.";
  }
  if ((await defaultGateways()).includes(ip)) {
    return "it is the default gateway, which every client of a published container port shares.";
  }
  if (!isPrivateIP(ip)) {
    return "it is a public address, which can be shared by many devices.";
  }
}

/** Default IPv4 gateways of the machine (Linux, so containers), for `refuseIPGrant()`. */
async function defaultGateways(): Promise<string[]> {
  const table = await readFile("/proc/net/route", "utf8").catch(() => "");
  return table
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) => cols[1] === "00000000" && cols[2] && cols[2] !== "00000000")
    .map((cols) => {
      const hex = cols[2]!;
      return [6, 4, 2, 0].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(".");
    });
}
