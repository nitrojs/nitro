import { readFile } from "node:fs/promises";
import { isIP } from "node:net";

/**
 * Normalize an IP address: lower case, without brackets, zone index or IPv4-mapped IPv6 prefix,
 * IPv6 addresses compressed (`fd00::5`).
 *
 * @returns `undefined` for anything that is not an IP address.
 */
export function normalizeIP(value: string | undefined): string | undefined {
  if (!value) {
    return;
  }
  let ip = value.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  ip = ip.replace(/%.*$/, "");
  const version = isIP(ip);
  if (version === 6) {
    // IPv4-mapped (`::ffff:127.0.0.1`, `::ffff:7f00:1`)
    const bytes = toBytes(ip)!;
    if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
      return bytes.slice(12).join(".");
    }
    return new URL(`http://[${ip}]`).hostname.slice(1, -1);
  }
  return version ? ip : undefined;
}

export function isLoopbackIP(ip: string | undefined): boolean {
  const normalized = normalizeIP(ip);
  return (
    !!normalized &&
    (normalized.includes(":") ? matchesCIDR(normalized, "::1/128") : normalized.startsWith("127."))
  );
}

const PRIVATE_RANGES = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10", // Carrier-grade NAT (Tailscale)
  "169.254.0.0/16",
  "fc00::/7",
  "fe80::/10",
];

/** Whether the address belongs to a private network (not loopback, not public). */
export function isPrivateIP(ip: string): boolean {
  return PRIVATE_RANGES.some((range) => matchesCIDR(ip, range));
}

/** Whether `ip` is the address of `range`, or belongs to it (`192.168.1.0/24`, `fd00::/8`). */
export function matchesCIDR(ip: string, range: string): boolean {
  const [base, bitsValue] = range.split("/");
  const a = toBytes(normalizeIP(ip));
  const b = toBytes(normalizeIP(base!));
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  const bits = bitsValue === undefined ? a.length * 8 : Number(bitsValue);
  if (!Number.isInteger(bits) || bits < 0 || bits > a.length * 8) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    const remaining = bits - i * 8;
    if (remaining <= 0) {
      break;
    }
    const mask = remaining >= 8 ? 0xff : (0xff << (8 - remaining)) & 0xff;
    if ((a[i]! & mask) !== (b[i]! & mask)) {
      return false;
    }
  }
  return true;
}

function toBytes(ip: string | undefined): number[] | undefined {
  if (!ip || !isIP(ip)) {
    return;
  }
  if (!ip.includes(":")) {
    return ip.split(".").map(Number);
  }
  let [head, tail = ""] = ip.split("::") as [string, string?];
  if (!ip.includes("::")) {
    tail = "";
  }
  const groups = (part: string) => {
    const out: number[] = [];
    for (const group of part ? part.split(":") : []) {
      if (group.includes(".")) {
        const v4 = group.split(".").map(Number);
        out.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
      } else {
        out.push(Number.parseInt(group, 16));
      }
    }
    return out;
  };
  const start = groups(head);
  const end = groups(tail);
  const words = [
    ...start,
    ...Array.from({ length: 8 - start.length - end.length }, () => 0),
    ...end,
  ];
  return words.flatMap((word) => [word >> 8, word & 0xff]);
}

/**
 * Why an IP address cannot be approved, if it cannot: addresses that many clients
 * share. `trustedIPs` in the config can still allow them.
 */
export async function refuseIPGrant(ip: string): Promise<string | undefined> {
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
