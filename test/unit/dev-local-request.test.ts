import type { H3Event } from "h3";
import { describe, expect, it } from "vitest";
import { isLocalDevRequest } from "../../src/dev/_request.ts";

const unixSocket = {
  readable: true,
  writable: true,
  address: () => ({}),
};

function event(opts: {
  ip?: string;
  host?: string;
  headers?: Record<string, string>;
  socket?: Record<string, unknown>;
}) {
  const req = Object.assign(
    new Request(`http://${opts.host || "localhost:3000"}/_vfs`, { headers: opts.headers }),
    { ip: opts.ip }
  );
  return {
    req,
    runtime: { node: { req: { socket: opts.socket || { remoteAddress: opts.ip } } } },
  } as unknown as H3Event;
}

describe("isLocalDevRequest", () => {
  it.each([
    { ip: "127.0.0.1" },
    { ip: "127.0.0.2", host: "127.0.0.1:3000" },
    { ip: "::1", host: "[::1]:3000" },
    { ip: "::ffff:127.0.0.1" },
    { ip: "127.0.0.1", host: "app.localhost:3000" },
    { ip: "::1", host: "[::]:3000" },
    { ip: "127.0.0.1", host: "0.0.0.0:3000" },
  ])("allows loopback requests ($ip, $host)", (opts) => {
    expect(isLocalDevRequest(event(opts))).toBe(true);
  });

  it.each([{ ip: "192.168.1.20" }, { ip: "10.0.0.1", host: "127.0.0.1:3000" }, { ip: undefined }])(
    "rejects requests from other hosts ($ip)",
    (opts) => {
      expect(isLocalDevRequest(event(opts))).toBe(false);
    }
  );

  it.each(["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip", "cf-connecting-ip"])(
    "rejects loopback requests relayed by a proxy or tunnel (%s)",
    (header) => {
      expect(isLocalDevRequest(event({ ip: "127.0.0.1", headers: { [header]: "8.8.8.8" } }))).toBe(
        false
      );
    }
  );

  it("rejects loopback requests for other host names", () => {
    expect(isLocalDevRequest(event({ ip: "127.0.0.1", host: "evil.example.com:3000" }))).toBe(
      false
    );
  });

  it("uses `x-forwarded-for` of requests through a unix socket", () => {
    const local = { "x-forwarded-for": "127.0.0.1" };
    const remote = { "x-forwarded-for": "8.8.8.8" };
    expect(isLocalDevRequest(event({ socket: unixSocket, headers: local }))).toBe(true);
    expect(isLocalDevRequest(event({ socket: unixSocket, headers: remote }))).toBe(false);
    expect(
      isLocalDevRequest(event({ socket: unixSocket, headers: local, host: "evil.example.com" }))
    ).toBe(false);
  });
});
