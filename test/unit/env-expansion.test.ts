import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const virtualRuntimeConfig = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, any> }));

vi.mock("#nitro/virtual/runtime-config", () => virtualRuntimeConfig);

import { expandEnv, isEnvExpansionEnabled } from "../../src/runtime/internal/env-expansion.ts";

function resetGate(envExpansion?: boolean) {
  virtualRuntimeConfig.runtimeConfig = { nitro: { envExpansion } };
  (isEnvExpansionEnabled as any)._cached = undefined;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetGate();
});

describe("isEnvExpansionEnabled", () => {
  it("is enabled by `experimental.envExpansion`", () => {
    resetGate(true);
    expect(isEnvExpansionEnabled()).toBe(true);
  });

  for (const [value, expected] of [
    ["1", true],
    ["true", true],
    ["false", false],
    ["0", false],
    ["", false],
  ] as const) {
    it(`NITRO_ENV_EXPANSION=${JSON.stringify(value)} is ${expected ? "enabled" : "disabled"}`, () => {
      resetGate();
      vi.stubEnv("NITRO_ENV_EXPANSION", value);
      expect(isEnvExpansionEnabled()).toBe(expected);
    });
  }

  it("prefers an explicit `experimental.envExpansion: false` over NITRO_ENV_EXPANSION", () => {
    resetGate(false);
    vi.stubEnv("NITRO_ENV_EXPANSION", "1");
    expect(isEnvExpansionEnabled()).toBe(false);
  });

  it("keeps the first resolved value when runtime config is mutated later", () => {
    resetGate(false);
    expect(isEnvExpansionEnabled()).toBe(false);
    virtualRuntimeConfig.runtimeConfig.nitro.envExpansion = true;
    expect(isEnvExpansionEnabled()).toBe(false);
  });
});

describe("expandEnv", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetGate(true);
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("leaves options untouched and warns when env expansion is disabled", () => {
    for (const value of ["false", "0", ""]) {
      resetGate();
      warn.mockClear();
      vi.stubEnv("NITRO_ENV_EXPANSION", value);
      vi.stubEnv("PGHOST", "db.internal");
      const options = { host: "{{PGHOST}}" };
      expect(expandEnv(options, `database connection "default"`)).toBe(options);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toContain(`database connection "default"`);
      expect(warn.mock.calls[0]![0]).toContain("experimental.envExpansion");
    }
  });

  it("does not warn when disabled and no option is an env placeholder", () => {
    resetGate(false);
    expandEnv({ a: "{{ a.b }}", b: "{{}}" }, "test");
    expect(warn).not.toHaveBeenCalled();
  });

  it("expands NITRO_ENV_EXPANSION enabled at runtime", () => {
    resetGate();
    vi.stubEnv("NITRO_ENV_EXPANSION", "1");
    vi.stubEnv("PGHOST", "db.internal");
    expect(expandEnv({ host: "{{PGHOST}}" }, "test")).toEqual({ host: "db.internal" });
  });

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

  it("leaves placeholders that are not env names alone", () => {
    expect(expandEnv({ a: "{{}}", b: "{{ a.b }}", c: "{{1A}}", d: "{a}" }, "test")).toEqual({
      a: "{{}}",
      b: "{{ a.b }}",
      c: "{{1A}}",
      d: "{a}",
    });
  });

  it("omits options whose whole-value variable is not set and warns", () => {
    const result = expandEnv({ url: "{{ NITRO_TEST_UNSET_URL }}", name: "db" }, `kv mount "/db"`);
    expect(result).toEqual({ name: "db" });
    expect("url" in result).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("NITRO_TEST_UNSET_URL");
    expect(warn.mock.calls[0]![0]).toContain(`kv mount "/db"`);
    expect(warn.mock.calls[0]![0]).toContain("omitted");
  });

  it("keeps options whose variable is set to an empty string", () => {
    vi.stubEnv("NITRO_TEST_EMPTY", "");
    expect(expandEnv({ token: "{{NITRO_TEST_EMPTY}}" }, "test")).toEqual({ token: "" });
  });

  it("replaces unset variables inside a larger string with an empty string and warns", () => {
    vi.stubEnv("PGHOST", "db.internal");
    expect(
      expandEnv({ url: "postgresql://{{NITRO_TEST_UNSET_USER}}@{{PGHOST}}/app" }, `kv mount "/db"`)
    ).toEqual({ url: "postgresql://@db.internal/app" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("NITRO_TEST_UNSET_USER");
    expect(warn.mock.calls[0]![0]).toContain(`kv mount "/db"`);
    expect(warn.mock.calls[0]![0]).toContain("empty string");
  });

  it("does not warn when every variable is set", () => {
    vi.stubEnv("PGHOST", "db.internal");
    expandEnv({ host: "{{PGHOST}}", url: "postgresql://{{PGHOST}}/app" }, "test");
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not interpret replacement patterns in env values", () => {
    vi.stubEnv("PGPASSWORD", "a$&b$1c$$");
    expect(expandEnv({ url: "postgresql://app:{{PGPASSWORD}}@db/app" }, "test")).toEqual({
      url: "postgresql://app:a$&b$1c$$@db/app",
    });
  });

  it("expands nested objects and arrays and leaves other values untouched", () => {
    vi.stubEnv("REDIS_HOST", "redis.internal");
    expect(
      expandEnv(
        {
          port: 6379,
          tls: false,
          lib: null,
          cluster: [{ host: "{{REDIS_HOST}}", port: 6380 }, "{{NITRO_TEST_UNSET}}"],
          nested: { deep: { host: "{{REDIS_HOST}}" } },
        },
        "test"
      )
    ).toEqual({
      port: 6379,
      tls: false,
      lib: null,
      cluster: [{ host: "redis.internal", port: 6380 }],
      nested: { deep: { host: "redis.internal" } },
    });
  });

  it("does not mutate the given options", () => {
    vi.stubEnv("PGHOST", "db.internal");
    const options = { host: "{{PGHOST}}", nested: { host: "{{PGHOST}}" } };
    expandEnv(options, "test");
    expect(options).toEqual({ host: "{{PGHOST}}", nested: { host: "{{PGHOST}}" } });
  });
});
