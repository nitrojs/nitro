import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { parseApproveArgs } from "../../src/cli/commands/approve.ts";
import { GRANT_TTL, Grants } from "../../src/dev/access/_grants.ts";
import { AccessNotices, describeClient, printable } from "../../src/dev/access/_notify.ts";
import { PENDING_TTL, PendingRequests, normalizeCode } from "../../src/dev/access/_pending.ts";
import { readStateFile, resolveStateDir } from "../../src/dev/access/_store.ts";

afterEach(() => {
  vi.useRealTimers();
});

describe("dev access: pending requests", () => {
  it("gives each device a code and a secret", () => {
    const pending = new PendingRequests();
    const created = pending.create("10.0.0.2", "Safari, iPhone")!;
    expect(created.code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
    expect(pending.get(created.secret)).toMatchObject({ ip: "10.0.0.2", label: "Safari, iPhone" });
    expect(pending.byCode(created.code.toLowerCase())).toBe(pending.get(created.secret));
    expect(pending.byCode(`${created.code.slice(0, 3)}-${created.code.slice(3)}`)).toBeDefined();
    expect(pending.get("other")).toBeUndefined();
  });

  it("limits requests per address and in total", () => {
    const pending = new PendingRequests();
    for (let i = 0; i < 3; i++) {
      expect(pending.create("10.0.0.2", "a")).toBeDefined();
    }
    expect(pending.create("10.0.0.2", "a")).toBeUndefined();
    for (let i = 3; i < 20; i++) {
      expect(pending.create(`10.0.1.${i}`, "a")).toBeDefined();
    }
    expect(pending.create("10.0.2.1", "a")).toBeUndefined();
  });

  it("expires requests", () => {
    vi.useFakeTimers();
    const pending = new PendingRequests();
    const { code, secret } = pending.create("10.0.0.2", "a")!;
    vi.advanceTimersByTime(PENDING_TTL - 1);
    expect(pending.byCode(code)).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(pending.byCode(code)).toBeUndefined();
    expect(pending.get(secret)).toBeUndefined();
    expect(pending.size).toBe(0);
  });

  it("normalizes typed codes", () => {
    expect(normalizeCode(" ab-c 2d3 ")).toBe("ABC2D3");
  });
});

describe("dev access: grants", () => {
  const dir = mkdtempSync(join(tmpdir(), "nitro-dev-grants-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps hashes of secrets only, for 24 hours", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const grants = new Grants(dir);
    const session = grants.add("session", { label: "Safari, iPhone" });
    grants.add("ip", { ip: "10.0.0.2" });
    await grants.flush();
    expect(JSON.stringify(await readStateFile(dir, "grants.json"))).not.toContain(session);

    const loaded = new Grants(dir);
    await loaded.load();
    expect(loaded.find("session", session)?.label).toBe("Safari, iPhone");
    expect(loaded.find("ip", "10.0.0.2")).toBeDefined();
    expect(loaded.find("session", "other")).toBeUndefined();

    vi.setSystemTime(Date.now() + GRANT_TTL);
    expect(loaded.find("session", session)).toBeUndefined();
  });

  it("closes the connections of revoked devices", async () => {
    const grants = new Grants(dir);
    const token = grants.add("token");
    const close = vi.fn();
    const untrack = grants.track(grants.find("token", token)!, close);
    const other = vi.fn();
    grants.track(grants.find("token", token)!, other);
    untrack();
    expect(grants.reset()).toBe(1);
    expect(close).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledOnce();
    expect(grants.find("token", token)).toBeUndefined();
    await grants.flush();
  });
});

describe("dev access: notices", () => {
  it("are throttled", () => {
    vi.useFakeTimers();
    const log = vi.fn();
    const notices = new AccessNotices(log);
    notices.notify("a", "first");
    notices.notify("a", "again");
    expect(log).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) {
      notices.notify(`key${i}`, "flood");
    }
    expect(log).toHaveBeenCalledTimes(10);
    vi.advanceTimersByTime(60_001);
    notices.notify("a", "later");
    expect(log).toHaveBeenLastCalledWith("later");
  });

  it("print values of requests without control characters", () => {
    expect(printable("a\u001B[31mb\nc\u2028d")).toBe("a[31mbcd");
    expect(printable("x".repeat(100), 10)).toBe(`${"x".repeat(9)}…`);
    expect(describeClient("curl/8.5.0")).toBe("curl/8.5.0");
    expect(describeClient("\u001B[2Jevil\nline")).toBe("[2Jevilline");
    expect(describeClient(undefined)).toBe("unknown client");
    expect(
      describeClient(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0"
      )
    ).toBe("Edge, Windows");
    expect(
      describeClient(
        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36"
      )
    ).toBe("Chrome, Android");
  });
});

describe("dev access: state directory", () => {
  it("is per project and outside of it", () => {
    const a = resolveStateDir("/projects/a");
    expect(a).not.toContain("/projects/a");
    expect(resolveStateDir("/projects/a/")).toBe(a);
    expect(resolveStateDir("/projects/b")).not.toBe(a);
  });
});

describe("nitro approve", () => {
  it.each<[string[], unknown]>([
    [["ABC234"], { action: "code", code: "ABC234", ip: false }],
    [["ABC234", "--ip"], { action: "code", code: "ABC234", ip: true }],
    [["--ip", "ABC234"], { action: "code", code: "ABC234", ip: true }],
    [["--ip", "192.168.1.20"], { action: "ip", ip: "192.168.1.20" }],
    [["--ip=[fd00::1]"], { action: "ip", ip: "fd00::1" }],
    [["--token"], { action: "token" }],
    [["--reset", "--dir", "app"], { action: "reset" }],
  ])("%j", (args, command) => {
    expect(parseApproveArgs(args).command).toEqual(command);
  });

  it.each([[[]], [["--token", "--reset"]], [["A", "B"]], [["--ip"]], [["--force"]]])(
    "refuses %j",
    (args) => {
      expect(parseApproveArgs(args).command).toBeUndefined();
    }
  );
});
