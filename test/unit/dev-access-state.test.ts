import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { parseApproveArgs } from "../../src/cli/commands/approve.ts";
import {
  AccessCodes,
  CODE_ALPHABET,
  CODE_TTL,
  normalizeCode,
  MAX_FAILURES,
  MAX_TRIES,
  useAccessCodes,
} from "../../src/dev/access/_codes.ts";
import { GRANT_TTL, Grants } from "../../src/dev/access/_grants.ts";
import { useAccessState } from "../../src/dev/access/_state.ts";
import {
  AccessNotices,
  boxed,
  describeClient,
  printable,
  ringTerminal,
} from "../../src/dev/access/_notify.ts";
import {
  accessDir,
  createLocalToken,
  hashSecret,
  readGrants,
  removeGrants,
  writeGrant,
} from "../../src/dev/access/_store.ts";

afterEach(() => {
  vi.useRealTimers();
});

describe("dev access: access codes", () => {
  it("gives each request a 6-digit code, accepted with its secret only", () => {
    const codes = new AccessCodes();
    const a = codes.create("10.0.0.2", "Safari, iPhone")!;
    const b = codes.create("10.0.0.3", "Chrome, Android")!;
    expect(a.request.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/);
    expect(codes.verify(b.secret, a.request.code).status).not.toBe("approved");
    expect(codes.verify("other", a.request.code)).toEqual({ status: "unknown" });
    expect(
      codes.verify(
        a.secret,
        ` ${a.request.code.slice(0, 2)} ${a.request.code.slice(2).toLowerCase()} `
      )
    ).toMatchObject({ status: "approved", request: { ip: "10.0.0.2", label: "Safari, iPhone" } });
    expect(codes.verify(a.secret, a.request.code)).toEqual({ status: "unknown" });
  });

  it("are formatted and typed without ambiguous characters", () => {
    expect(normalizeCode(" k7-fq ")).toBe("K7FQ");
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      seen.add(new AccessCodes().create("10.0.0.2", "a")!.request.code);
    }
    const chars = new Set([...seen].join(""));
    expect([...chars].every((c) => CODE_ALPHABET.includes(c))).toBe(true);
    expect(chars.size).toBeGreaterThan(25);
  });

  it("ends a request after 5 wrong codes", () => {
    const codes = new AccessCodes();
    const { secret, request } = codes.create("10.0.0.2", "a")!;
    const wrong = "000000";
    for (let i = 1; i < MAX_TRIES; i++) {
      expect(codes.verify(secret, wrong)).toEqual({
        status: "wrong",
        remaining: MAX_TRIES - i,
        paused: false,
      });
    }
    expect(codes.verify(secret, wrong)).toMatchObject({ status: "wrong", remaining: 0 });
    expect(codes.verify(secret, request.code)).toEqual({ status: "unknown" });
  });

  it("pauses codes after 30 wrong codes per hour, whatever the request", () => {
    vi.useFakeTimers();
    const codes = new AccessCodes();
    const results = [];
    // In parallel, from new requests of many clients
    for (let i = 0; i < MAX_FAILURES + 5; i++) {
      const created = codes.create(`10.0.${i}.1`, "a");
      if (created) {
        const wrong = "000000";
        results.push(codes.verify(created.secret, wrong));
      }
      if (i % 10 === 9) {
        vi.advanceTimersByTime(CODE_TTL);
      }
    }
    expect(results.filter((r) => r.status === "wrong")).toHaveLength(MAX_FAILURES);
    expect(results.filter((r) => r.status === "wrong" && r.paused)).toHaveLength(1);
    expect(codes.pausedUntil()).toBeGreaterThan(Date.now());
    expect(codes.create("10.1.0.1", "a")).toBeUndefined();

    vi.advanceTimersByTime(60 * 60_000);
    expect(codes.pausedUntil()).toBeUndefined();
    expect(codes.create("10.1.0.1", "a")).toBeDefined();
  });

  it("pauses codes when tries run in parallel", async () => {
    const codes = new AccessCodes();
    const requests = Array.from({ length: 7 }, (_, i) => codes.create(`10.0.0.${i}`, "a")!);
    const tries = await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        await Promise.resolve();
        const { secret, request } = requests[i % requests.length]!;
        return codes.verify(secret, "000000");
      })
    );
    expect(tries.filter((r) => r.status === "wrong")).toHaveLength(MAX_FAILURES);
    expect(codes.pausedUntil()).toBeDefined();
  });

  it("keeps requests and wrong codes across dev servers of the process", () => {
    const rootDir = `/projects/codes-${Math.random()}`;
    const state = useAccessState(rootDir, () => {});
    const codes = state.codes;
    // Config reloads and bundler restarts create a new dev server
    state.release();
    expect(useAccessState(rootDir, () => {}).codes).toBe(codes);
    const { secret, request } = codes.create("10.0.0.2", "a")!;
    expect(useAccessCodes(rootDir)).toBe(codes);
    expect(useAccessCodes(`${rootDir}-other`)).not.toBe(codes);
    expect(useAccessCodes(rootDir).verify(secret, request.code).status).toBe("approved");
  });

  it("limits requests per address and in total", () => {
    const codes = new AccessCodes();
    for (let i = 0; i < 3; i++) {
      expect(codes.create("10.0.0.2", "a")).toBeDefined();
    }
    expect(codes.create("10.0.0.2", "a")).toBeUndefined();
    for (let i = 3; i < 20; i++) {
      expect(codes.create(`10.0.1.${i}`, "a")).toBeDefined();
    }
    expect(codes.create("10.0.2.1", "a")).toBeUndefined();
  });

  it("expires requests after 5 minutes", () => {
    vi.useFakeTimers();
    const codes = new AccessCodes();
    const { secret, request } = codes.create("10.0.0.2", "a")!;
    vi.advanceTimersByTime(CODE_TTL);
    expect(codes.verify(secret, request.code)).toEqual({ status: "unknown" });
  });
});

describe("dev access: grants", () => {
  const root = mkdtempSync(join(tmpdir(), "nitro-dev-grants-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  let n = 0;
  const newDir = () => accessDir(join(root, `p${n++}`));

  it("are files named by kind and hash, without secrets", async () => {
    const dir = newDir();
    const grants = new Grants(dir);
    const session = await grants.add("session");
    await grants.add("ip", "10.0.0.2");
    const local = await createLocalToken(dir);
    const names = readdirSync(dir).sort();
    expect(names).toEqual(
      [
        `ip-${hashSecret("10.0.0.2")}.json`,
        `local-${hashSecret(local.token)}.json`,
        `session-${hashSecret(session)}.json`,
      ].sort()
    );
    const contents = names.map((name) => readFileSync(join(dir, name), "utf8")).join("\n");
    expect(contents).not.toContain(session);
    expect(contents).not.toContain(local.token);
    await local.release();
    expect(readdirSync(dir)).toHaveLength(2);
    grants.close();
  });

  it("are shared by dev servers of the project, for 24 hours", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const dir = newDir();
    const a = new Grants(dir);
    const b = new Grants(dir);
    const session = await a.add("session");
    expect(await b.find("session", session)).toBeDefined();
    expect(await b.find("session", "other")).toBeUndefined();
    expect(await b.find("token", session)).toBeUndefined();

    vi.setSystemTime(Date.now() + GRANT_TTL);
    expect(await b.find("session", session)).toBeUndefined();
    await b.sync();
    expect(readdirSync(dir)).toHaveLength(0);
    a.close();
    b.close();
  });

  it("grant nothing when malformed", async () => {
    const dir = newDir();
    const expires = Date.now() + GRANT_TTL;
    await writeGrant(dir, { kind: "token", hash: hashSecret("t"), expires });
    writeFileSync(join(dir, `session-${hashSecret("s")}.json`), "{");
    writeFileSync(join(dir, `session-${hashSecret("x")}.json`), JSON.stringify({ expires: "x" }));
    // IP grants must name the address they are the hash of
    writeFileSync(
      join(dir, `ip-${hashSecret("10.0.0.2")}.json`),
      JSON.stringify({ expires, ip: "10.0.0.3" })
    );
    writeFileSync(join(dir, "token-abc.json"), JSON.stringify({ expires }));
    const grants = new Grants(dir);
    await grants.ready;
    expect(await grants.find("session", "s")).toBeUndefined();
    expect(await grants.find("session", "x")).toBeUndefined();
    expect(await grants.find("ip", "10.0.0.2")).toBeUndefined();
    expect(await grants.find("ip", "10.0.0.3")).toBeUndefined();
    expect(await grants.find("token", "t")).toBeDefined();
    expect((await readGrants(dir)).map((g) => g.kind)).toEqual(["token"]);
    grants.close();
  });

  it("close the connections of revoked clients", async () => {
    const dir = newDir();
    const grants = new Grants(dir);
    await writeGrant(dir, { kind: "token", hash: hashSecret("t"), expires: Date.now() + 60_000 });
    const grant = (await grants.find("token", "t"))!;
    const close = vi.fn();
    const untrack = grants.track(grant, close);
    const other = vi.fn();
    grants.track(grant, other);
    untrack();
    expect(await removeGrants(dir)).toBe(1);
    await grants.sync();
    expect(close).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledOnce();
    expect(await grants.find("token", "t")).toBeUndefined();
    grants.close();
  });

  it("approve nothing when the directory cannot be written", async () => {
    const file = join(root, "file");
    writeFileSync(file, "");
    const grants = new Grants(join(file, "dev-access"));
    await expect(grants.add("session")).rejects.toThrow();
    await expect(grants.add("ip", "10.0.0.2")).rejects.toThrow();
    grants.close();
  });

  it("are not reported as removed when the directory cannot be read", async () => {
    const file = join(root, "not-a-dir");
    writeFileSync(file, "");
    expect(await removeGrants(newDir())).toBe(0);
    await expect(removeGrants(file)).rejects.toThrow(/ENOTDIR/);
  });
});

describe("dev access: notices", () => {
  it("are throttled", () => {
    vi.useFakeTimers();
    const log = vi.fn();
    const notices = new AccessNotices(log);
    expect(notices.notify("a", "first")).toBe(true);
    expect(notices.notify("a", "again")).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) {
      notices.notify(`key${i}`, "flood");
    }
    expect(log).toHaveBeenCalledTimes(10);
    expect(notices.notify("code", "code", { interval: 0, channel: "codes" })).toBe(true);
    vi.advanceTimersByTime(60_001);
    notices.notify("a", "later");
    expect(log).toHaveBeenLastCalledWith("later");
  });

  it("rings interactive terminals only, with a fixed text", () => {
    vi.stubEnv("TERM", "xterm-256color");
    const write = vi.fn();
    expect(ringTerminal("a\u001B]0;b\u0007; c", { isTTY: true, write })).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith("\u0007\u001B]9;a]0,b, c\u0007");
    expect(ringTerminal("a", { isTTY: false, write })).toBe(false);
    vi.stubEnv("TERM", "dumb");
    expect(ringTerminal("a", { isTTY: true, write })).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
  });

  it("shows a code in a box", () => {
    expect(boxed("K7FQ")).toBe(["  ╭──────────╮", "  │   K7FQ   │", "  ╰──────────╯"].join("\n"));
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
    expect(
      describeClient(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0.0.0 Safari/537.36"
      )
    ).toBe("Chrome, Linux");
    expect(
      describeClient(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/130.0.0.0 Safari/537.36"
      )
    ).toBe("Chrome, Linux");
  });
});

describe("nitro approve", () => {
  it.each<[string[], unknown]>([
    [["--ip", "192.168.1.20"], { action: "ip", ip: "192.168.1.20" }],
    [["--ip=[fd00::1]"], { action: "ip", ip: "fd00::1" }],
    [["--ip", "FD00:0:0:0:0:0:0:5"], { action: "ip", ip: "fd00::5" }],
    [["--token"], { action: "token" }],
    [["--reset", "--dir", "app"], { action: "reset" }],
  ])("%j", (args, command) => {
    expect(parseApproveArgs(args).command).toEqual(command);
  });

  it.each([
    [[]],
    [["--token", "--reset"]],
    [["123456"]],
    [["123456", "--ip"]],
    [["--ip"]],
    [["--ip", "host"]],
    [["--force"]],
    [["--reset=false"]],
    [["--token=false"]],
    [["--token="]],
  ])("refuses %j", (args) => {
    expect(parseApproveArgs(args).command).toBeUndefined();
  });
});
