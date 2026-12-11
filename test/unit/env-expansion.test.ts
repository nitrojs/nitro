import { afterEach, describe, expect, it, vi } from "vitest";

const virtualRuntimeConfig = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, any> }));

vi.mock("#nitro/virtual/runtime-config", () => virtualRuntimeConfig);

import { expandEnv } from "../../src/runtime/internal/env-expansion.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  virtualRuntimeConfig.runtimeConfig = {};
});

describe("expandEnv", () => {
  it("expands whole-value, interpolated and padded placeholders", () => {
    vi.stubEnv("PGUSER", "app");
    vi.stubEnv("PGPASSWORD", "s3cret");
    vi.stubEnv("PGHOST", "db.internal");
    expect(
      expandEnv(
        {
          password: "{{ PGPASSWORD }}",
          url: "postgresql://{{PGUSER}}:{{ PGPASSWORD }}@{{PGHOST}}/app",
        },
        "test"
      )
    ).toEqual({
      password: "s3cret",
      url: "postgresql://app:s3cret@db.internal/app",
    });
  });

  it("expands a string", () => {
    vi.stubEnv("APP_DOMAIN", "example.com");
    expect(expandEnv("https://{{APP_DOMAIN}}/api", "test")).toBe("https://example.com/api");
  });

  it("leaves placeholders that are not env names alone", () => {
    expect(expandEnv({ a: "{{}}", b: "{{ a.b }}", c: "{{1A}}", d: "{a}" }, "test")).toEqual({
      a: "{{}}",
      b: "{{ a.b }}",
      c: "{{1A}}",
      d: "{a}",
    });
  });

  it("throws when a variable without a default is not set", () => {
    expect(() =>
      expandEnv({ url: "redis://{{ NITRO_TEST_UNSET }}:6379", name: "db" }, `kv mount "/db"`)
    ).toThrow(
      'Environment variable `NITRO_TEST_UNSET` used in kv mount "/db" is not set. Set it, or provide a default with `{{NITRO_TEST_UNSET:-default}}`.'
    );
    expect(() => expandEnv({ cluster: [{ host: "{{NITRO_TEST_UNSET}}" }] }, "test")).toThrow(
      "NITRO_TEST_UNSET"
    );
  });

  it("keeps values whose variable is set to an empty string", () => {
    vi.stubEnv("NITRO_TEST_EMPTY", "");
    expect(expandEnv({ token: "{{NITRO_TEST_EMPTY}}" }, "test")).toEqual({ token: "" });
  });

  it("uses `{{VAR-default}}` when unset and `{{VAR:-default}}` when unset or empty", () => {
    vi.stubEnv("NITRO_TEST_EMPTY", "");
    vi.stubEnv("PGHOST", "db.internal");
    expect(
      expandEnv(
        {
          a: "{{NITRO_TEST_UNSET-fallback}}",
          b: "{{ NITRO_TEST_UNSET :- fallback }}",
          c: "{{NITRO_TEST_EMPTY-fallback}}",
          d: "{{NITRO_TEST_EMPTY:-fallback}}",
          e: "{{PGHOST:-localhost}}",
          f: "{{NITRO_TEST_UNSET:-}}",
          g: "redis://{{NITRO_TEST_UNSET:-localhost:6379}}/0",
        },
        "test"
      )
    ).toEqual({
      a: "fallback",
      b: "fallback",
      c: "",
      d: "fallback",
      e: "db.internal",
      f: "",
      g: "redis://localhost:6379/0",
    });
  });

  it("does not interpret replacement patterns in env values", () => {
    vi.stubEnv("PGPASSWORD", "a$&b$1c$$");
    expect(expandEnv({ url: "postgresql://app:{{PGPASSWORD}}@db/app" }, "test")).toEqual({
      url: "postgresql://app:a$&b$1c$$@db/app",
    });
  });

  it("expands nested objects and arrays and leaves other values untouched", () => {
    vi.stubEnv("REDIS_HOST", "redis.internal");
    const lib = () => {};
    expect(
      expandEnv(
        {
          port: 6379,
          tls: false,
          lib,
          empty: null,
          cluster: [{ host: "{{REDIS_HOST}}", port: 6380 }, "{{REDIS_HOST}}"],
          nested: { deep: { host: "{{REDIS_HOST}}" } },
        },
        "test"
      )
    ).toEqual({
      port: 6379,
      tls: false,
      lib,
      empty: null,
      cluster: [{ host: "redis.internal", port: 6380 }, "redis.internal"],
      nested: { deep: { host: "redis.internal" } },
    });
  });

  it("leaves values untouched with `nitro.envExpansion: false`", () => {
    virtualRuntimeConfig.runtimeConfig = { nitro: { envExpansion: false } };
    const options = { host: "{{NITRO_TEST_UNSET}}" };
    expect(expandEnv(options, "test")).toBe(options);
  });

  for (const [value, enabled] of [
    ["false", false],
    ["0", false],
    ["true", true],
    ["1", true],
  ] as const) {
    it(`NITRO_ENV_EXPANSION=${value} ${enabled ? "keeps it enabled" : "disables it"}`, () => {
      vi.stubEnv("NITRO_ENV_EXPANSION", value);
      vi.stubEnv("PGHOST", "db.internal");
      expect(expandEnv({ host: "{{PGHOST}}" }, "test")).toEqual({
        host: enabled ? "db.internal" : "{{PGHOST}}",
      });
    });
  }

  it("prefers the `nitro.envExpansion` runtime config over NITRO_ENV_EXPANSION", () => {
    vi.stubEnv("PGHOST", "db.internal");
    vi.stubEnv("NITRO_ENV_EXPANSION", "false");
    virtualRuntimeConfig.runtimeConfig = { nitro: { envExpansion: true } };
    expect(expandEnv("{{PGHOST}}", "test")).toBe("db.internal");
    vi.stubEnv("NITRO_ENV_EXPANSION", "true");
    virtualRuntimeConfig.runtimeConfig = { nitro: { envExpansion: false } };
    expect(expandEnv("{{PGHOST}}", "test")).toBe("{{PGHOST}}");
  });

  it("does not mutate the given options", () => {
    vi.stubEnv("PGHOST", "db.internal");
    const options = { host: "{{PGHOST}}", nested: { host: "{{PGHOST}}" } };
    expandEnv(options, "test");
    expect(options).toEqual({ host: "{{PGHOST}}", nested: { host: "{{PGHOST}}" } });
  });
});
