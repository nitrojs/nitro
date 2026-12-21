import { describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import { nodeAccessContext } from "../../src/dev/access/_request.ts";
import { isLoopbackIP, isPrivateIP, matchesCIDR, normalizeIP } from "../../src/dev/access/_ip.ts";
import { ipApprovalApplies, isInternalPath, normalizePath } from "../../src/dev/access/_rules.ts";
import {
  type AccessRequest,
  isCrossSiteRequest,
  isLocalHost,
  isLocalRequest,
  parseHostname,
} from "../../src/dev/access/_trust.ts";

function request(
  input: Partial<Omit<AccessRequest, "header">> & { headers?: Record<string, string> } = {}
): AccessRequest {
  const headers = Object.fromEntries(
    Object.entries(input.headers || {}).map(([key, value]) => [key.toLowerCase(), value])
  );
  return {
    peer: "127.0.0.1",
    host: "localhost:3000",
    method: "GET",
    url: "/",
    upgrade: false,
    ...input,
    header: (name) => headers[name],
  };
}

describe("dev access: IP addresses", () => {
  it.each([
    ["127.0.0.1", "127.0.0.1"],
    ["::ffff:127.0.0.1", "127.0.0.1"],
    ["::ffff:7f00:1", "127.0.0.1"],
    ["[::1]", "::1"],
    ["fe80::1%eth0", "fe80::1"],
    ["fd00:0:0:0:0:0:0:5", "fd00::5"],
    ["FD00:0000::0005", "fd00::5"],
    ["[2001:DB8:0:0:1:0:0:1]", "2001:db8::1:0:0:1"],
    ["localhost", undefined],
    ["", undefined],
    ["1.2.3", undefined],
  ])("normalizes %j", (input, expected) => {
    expect(normalizeIP(input)).toBe(expected);
  });

  it("detects loopback and private addresses", () => {
    expect(["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1"].map(isLoopbackIP)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(["10.0.0.1", "192.168.1.1", "0.0.0.0", "::", undefined].map(isLoopbackIP)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(
      ["10.1.2.3", "172.16.0.1", "192.168.0.1", "100.64.0.1", "fd00::1"].map(isPrivateIP)
    ).toEqual([true, true, true, true, true]);
    expect(["8.8.8.8", "172.32.0.1", "2001:db8::1"].map(isPrivateIP)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("matches CIDR ranges", () => {
    expect(matchesCIDR("192.168.1.20", "192.168.1.0/24")).toBe(true);
    expect(matchesCIDR("192.168.2.20", "192.168.1.0/24")).toBe(false);
    expect(matchesCIDR("192.168.1.20", "192.168.1.20")).toBe(true);
    expect(matchesCIDR("::ffff:192.168.1.20", "192.168.1.0/24")).toBe(true);
    expect(matchesCIDR("fd00::5", "fd00::/8")).toBe(true);
    expect(matchesCIDR("192.168.1.20", "not-an-ip/8")).toBe(false);
  });
});

describe("dev access: local requests", () => {
  it.each<[string, Parameters<typeof request>[0], boolean]>([
    ["loopback peer and host", {}, true],
    ["IPv6 loopback", { peer: "::1", host: "[::1]:3000" }, true],
    ["IPv4-mapped loopback peer", { peer: "::ffff:127.0.0.1" }, true],
    ["*.localhost host", { host: "app.localhost:3000" }, true],
    ["loopback IP host", { host: "127.0.0.1:3000" }, true],
    ["unix socket", { peer: "unix", host: "localhost" }, true],
    ["unspecified address host", { host: "[::]:3000" }, false],
    ["unspecified IPv4 host", { host: "0.0.0.0:3000" }, false],
    ["host with trailing dot", { host: "localhost.:3000" }, true],
    ["LAN peer", { peer: "192.168.1.20" }, false],
    ["unknown peer", { peer: undefined }, false],
    ["missing host", { host: undefined }, false],
    ["other host", { host: "example.com" }, false],
    ["LAN IP host", { host: "192.168.1.10:3000" }, false],
    ["host with path characters", { host: "localhost/x" }, false],
    ["forwarded client", { headers: { "x-forwarded-for": "203.0.113.9" } }, false],
    [
      "forwarded chain with a client",
      { headers: { "x-forwarded-for": "127.0.0.1, 10.0.0.2" } },
      false,
    ],
    ["forwarded loopback", { headers: { "x-forwarded-for": "127.0.0.1" } }, true],
    ["x-real-ip", { headers: { "x-real-ip": "10.0.0.2" } }, false],
    ["cf-connecting-ip", { headers: { "cf-connecting-ip": "203.0.113.9" } }, false],
    ["forwarded host", { headers: { "x-forwarded-host": "example.com" } }, false],
    ["Forwarded for", { headers: { forwarded: 'for="[2001:db8::1]"' } }, false],
    ["Forwarded loopback", { headers: { forwarded: "for=127.0.0.1;host=localhost:3000" } }, true],
    ["Forwarded host", { headers: { forwarded: "for=127.0.0.1;host=example.com" } }, false],
    ["Forwarded without a client", { headers: { forwarded: "proto=https;by=203.0.113.9" } }, false],
    ["malformed Forwarded", { headers: { forwarded: "8.8.8.8" } }, false],
    ["upgrade without origin", { upgrade: true }, true],
    [
      "upgrade from a local page",
      { upgrade: true, headers: { origin: "http://localhost:5173" } },
      true,
    ],
    [
      "upgrade from another site",
      { upgrade: true, headers: { origin: "https://example.com" } },
      false,
    ],
    ["upgrade with a null origin", { upgrade: true, headers: { origin: "null" } }, false],
  ])("%s", (_, input, expected) => {
    expect(isLocalRequest(request(input))).toBe(expected);
  });

  it("trusts listed hosts", () => {
    const opts = { trustedHosts: ["myapp.test", ".dev.test"] };
    expect(isLocalRequest(request({ host: "myapp.test" }), opts)).toBe(true);
    expect(isLocalRequest(request({ host: "a.dev.test:3000" }), opts)).toBe(true);
    expect(isLocalRequest(request({ host: "dev.test" }), opts)).toBe(true);
    expect(isLocalRequest(request({ host: "other.test" }), opts)).toBe(false);
    expect(isLocalRequest(request({ host: "myapp.test", peer: "10.0.0.2" }), opts)).toBe(false);
  });

  it("parses host names", () => {
    expect(parseHostname("LOCALHOST:3000")).toBe("localhost");
    expect(parseHostname("[::1]:3000")).toBe("::1");
    expect(parseHostname("[::ffff:127.0.0.1]")).toBe("127.0.0.1");
    expect(parseHostname("a b")).toBeUndefined();
    expect(parseHostname("")).toBeUndefined();
  });

  it.each([
    "localhost:3000",
    "LOCALHOST.",
    "[::1]",
    "[::1]:3000",
    "[::ffff:127.0.0.1]",
    "a.localhost.",
  ])("accepts the local host %s", (host) => {
    expect(isLocalHost(host)).toBe(true);
  });

  it.each([
    "[::1]evil.com",
    "[::1].evil.com:80",
    "[::1]:3000x",
    "[::1",
    "[localhost]",
    "localhost:3000x",
    "localhost:3000:3000",
    "localhost]",
    "::1",
  ])("rejects the malformed host %s", (host) => {
    expect(parseHostname(host)).toBeUndefined();
    expect(isLocalHost(host)).toBe(false);
  });
});

describe("dev access: cross-site requests", () => {
  it.each<[string, Record<string, string>, string | undefined, boolean]>([
    ["no origin", {}, "localhost:3000", false],
    ["sec-fetch-site cross-site", { "sec-fetch-site": "cross-site" }, "localhost:3000", true],
    ["sec-fetch-site same-origin", { "sec-fetch-site": "same-origin" }, "localhost:3000", false],
    ["same host", { origin: "http://localhost:3000" }, "localhost:3000", false],
    ["other port of localhost", { origin: "http://localhost:5173" }, "localhost:3000", false],
    ["loopback IP and localhost", { origin: "http://127.0.0.1:5173" }, "localhost:3000", false],
    ["other host", { origin: "https://example.com" }, "localhost:3000", true],
    ["null origin", { origin: "null" }, "localhost:3000", true],
    [
      "LAN page on its own host",
      { origin: "http://192.168.1.10:3000" },
      "192.168.1.10:3000",
      false,
    ],
  ])("%s", (_, headers, host, expected) => {
    expect(isCrossSiteRequest(request({ headers, host }))).toBe(expected);
  });

  it("allows trusted origins", () => {
    const req = request({
      headers: { origin: "https://studio.example", "sec-fetch-site": "cross-site" },
    });
    expect(isCrossSiteRequest(req, { trustedOrigins: ["https://studio.example"] })).toBe(false);
    expect(isCrossSiteRequest(req, { trustedOrigins: ["https://other.example"] })).toBe(true);
  });
});

describe("dev access: IP approvals", () => {
  it("apply to requests for an IP or a trusted host, from no other page", () => {
    expect(ipApprovalApplies(request({ host: "192.168.1.10:3000" }), {})).toBe(true);
    expect(ipApprovalApplies(request({ host: "evil.example:3000" }), {})).toBe(false);
    expect(ipApprovalApplies(request({ host: "dev.test" }), { trustedHosts: ["dev.test"] })).toBe(
      true
    );
    const fromPage = (origin: string) =>
      ipApprovalApplies(request({ host: "192.168.1.10:3000", headers: { origin } }), {});
    expect(fromPage("http://192.168.1.10:3000")).toBe(true);
    expect(fromPage("https://evil.example")).toBe(false);
  });

  it("apply to requests from trusted origins, spelled as for cross-site requests", () => {
    const req = request({
      host: "192.168.1.10:3000",
      headers: { origin: "https://studio.example", "sec-fetch-site": "cross-site" },
    });
    const opts = { trustedOrigins: ["https://Studio.example/"] };
    expect(isCrossSiteRequest(req, opts)).toBe(false);
    expect(ipApprovalApplies(req, opts)).toBe(true);
  });
});

describe("dev access: internal routes", () => {
  it.each([
    ["/_vfs", "/"],
    ["/_vfs.json/x", "/"],
    ["/_nitro/tasks", "/"],
    ["/_NITRO/tasks/x", "/"],
    ["//_nitro/tasks/x", "/"],
    ["/x/../_nitro/tasks", "/"],
    ["/%5Fnitro/tasks", "/"],
    ["/%2e%2e/_vfs", "/"],
    ["/_nitro;x/tasks", "/"],
    ["/app/_vfs", "/app/"],
    ["/_vfs", "/app/"],
  ])("%s (baseURL: %s)", (url, baseURL) => {
    expect(isInternalPath(normalizePath(url, baseURL))).toBe(true);
  });

  it.each(["/", "/api/_nitro", "/_nitrogen", "/_vfsx", "/_nitro/dev/reload"])(
    "%s is not internal",
    (url) => {
      expect(isInternalPath(normalizePath(url))).toBe(false);
    }
  );
});

describe("request of `authorize`", () => {
  it("has the peer address as `ip`, IPv4-mapped IPv6 addresses as IPv4", () => {
    const node = (remoteAddress: string) =>
      ({
        socket: { remoteAddress },
        headers: { host: "192.168.1.2:3000", "x-forwarded-for": "10.0.0.1" },
        rawHeaders: [],
        method: "GET",
        url: "/",
      }) as unknown as IncomingMessage;
    expect(nodeAccessContext(node("::ffff:192.168.1.5")).request().ip).toBe("192.168.1.5");
    expect(nodeAccessContext(node("192.168.1.5")).request().ip).toBe("192.168.1.5");
  });
});
