import type { NetworkInterfaceInfo } from "node:os";
import { parseArgs } from "citty";
import { stripAnsi } from "consola/utils";
import { serve } from "srvx";
import { afterEach, describe, expect, it } from "vitest";
import {
  devListenOptions,
  formatDevServerURLs,
  getDevServerURLs,
  normalizeHostArgs,
  resolveDevHostname,
} from "../../src/cli/_host.ts";

const argsDef = {
  host: { type: "string" },
  port: { type: "string" },
  _dir: { type: "positional", default: "." },
} as const;

const interfaces = {
  lo: [
    { address: "127.0.0.1", family: "IPv4", internal: true },
    { address: "::1", family: "IPv6", internal: true },
  ],
  eth0: [
    { address: "192.168.1.5", family: "IPv4", internal: false },
    { address: "fe80::1", family: "IPv6", internal: false },
    { address: "2001:db8::5", family: "IPv6", internal: false },
  ],
  wlan0: [{ address: "10.0.0.7", family: 4, internal: false }],
} as unknown as NodeJS.Dict<NetworkInterfaceInfo[]>;

describe("normalizeHostArgs", () => {
  it.each([
    [[], undefined, "."],
    [["--host"], "true", "."],
    [["--host", "--port", "3001"], "true", "."],
    [["--port", "3001", "--host"], "true", "."],
    [["app", "--host"], "true", "app"],
    [["--host", "0.0.0.0"], "0.0.0.0", "."],
    [["--host=0.0.0.0"], "0.0.0.0", "."],
    [["--host", "true"], "true", "."],
    [["--host", "myhost.test", "app"], "myhost.test", "app"],
  ])("%j", (rawArgs, host, dir) => {
    const args = parseArgs(normalizeHostArgs(rawArgs), argsDef);
    expect(args.host).toBe(host);
    expect(args._dir).toBe(dir);
  });

  it("keeps the port after a bare `--host`", () => {
    expect(parseArgs(normalizeHostArgs(["--host", "--port", "3001"]), argsDef).port).toBe("3001");
  });
});

describe("resolveDevHostname", () => {
  it.each([
    [undefined, "localhost"],
    ["", "localhost"],
    ["true", undefined],
    ["0.0.0.0", "0.0.0.0"],
    ["::", "::"],
    ["192.168.1.5", "192.168.1.5"],
  ])("%j -> %j", (host, hostname) => {
    expect(resolveDevHostname(host)).toBe(hostname);
  });
});

describe("devListenOptions", () => {
  const env = process.env.HOST;
  afterEach(() => {
    if (env === undefined) {
      delete process.env.HOST;
    } else {
      process.env.HOST = env;
    }
  });

  const listen = async (hostname: string | undefined) => {
    const server = serve({
      ...devListenOptions(hostname),
      port: 0,
      silent: true,
      fetch: () => new Response("ok"),
    });
    await server.ready();
    const host = new URL(server.url!).hostname;
    await server.close(true);
    return host;
  };

  it("listens on all addresses whatever `HOST` is", async () => {
    process.env.HOST = "127.0.0.1";
    expect(["[::]", "0.0.0.0"]).toContain(await listen(resolveDevHostname("true")));
  });

  it("listens on the given hostname", async () => {
    process.env.HOST = "0.0.0.0";
    expect(await listen(resolveDevHostname("127.0.0.1"))).toBe("127.0.0.1");
  });
});

describe("getDevServerURLs", () => {
  it("prints localhost for localhost", () => {
    expect(getDevServerURLs({ hostname: "localhost", port: 3000, interfaces })).toEqual({
      local: ["http://localhost:3000/"],
      network: [],
      localOnly: true,
    });
  });

  it.each([undefined, "0.0.0.0", "::", "[::]"])(
    "lists the IPv4 addresses of the network for %j",
    (hostname) => {
      expect(getDevServerURLs({ hostname, port: 3000, interfaces })).toEqual({
        local: ["http://localhost:3000/"],
        network: ["http://192.168.1.5:3000/", "http://10.0.0.7:3000/"],
        localOnly: false,
      });
    }
  );

  it.each([
    ["127.0.0.1", "http://127.0.0.1:3000/"],
    ["::1", "http://[::1]:3000/"],
    ["[::1]", "http://[::1]:3000/"],
    ["app.localhost", "http://app.localhost:3000/"],
  ])("treats %j as local", (hostname, url) => {
    expect(getDevServerURLs({ hostname, port: 3000, interfaces })).toEqual({
      local: [url],
      network: [],
      localOnly: true,
    });
  });

  it.each([
    ["192.168.1.5", "http://192.168.1.5:3000/"],
    ["myhost.test", "http://myhost.test:3000/"],
    ["2001:db8::5", "http://[2001:db8::5]:3000/"],
  ])("treats %j as a network address", (hostname, url) => {
    expect(getDevServerURLs({ hostname, port: 3000, interfaces })).toEqual({
      local: [],
      network: [url],
      localOnly: false,
    });
  });

  it("adds the protocol and base URL", () => {
    expect(
      getDevServerURLs({
        hostname: "0.0.0.0",
        port: "8443",
        protocol: "https:",
        baseURL: "/app/",
        interfaces,
      })
    ).toMatchObject({
      local: ["https://localhost:8443/app/"],
      network: ["https://192.168.1.5:8443/app/", "https://10.0.0.7:8443/app/"],
    });
  });
});

describe("formatDevServerURLs", () => {
  const format = (...args: Parameters<typeof formatDevServerURLs>) =>
    formatDevServerURLs(...args).map((line) => stripAnsi(line));

  it("hints at `--host` when only local", () => {
    expect(
      format(getDevServerURLs({ hostname: "localhost", port: 3000 }), { accessControl: true })
    ).toEqual(["  ➜  Local:   http://localhost:3000/", "  ➜  Network: use --host to expose"]);
  });

  it("explains access control when exposed", () => {
    expect(
      format(getDevServerURLs({ hostname: undefined, port: 3000, interfaces }), {
        accessControl: true,
      })
    ).toEqual([
      "  ➜  Local:   http://localhost:3000/",
      "  ➜  Network: http://192.168.1.5:3000/",
      "  ➜  Network: http://10.0.0.7:3000/",
      "              Other devices are asked for an access code shown in this terminal.",
    ]);
  });

  it("omits the access control line when disabled", () => {
    expect(
      format(getDevServerURLs({ hostname: "192.168.1.5", port: 3000 }), { accessControl: false })
    ).toEqual(["  ➜  Network: http://192.168.1.5:3000/"]);
  });
});
