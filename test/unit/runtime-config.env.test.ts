import { afterEach, describe, expect, it, vi } from "vitest";

const virtualRuntimeConfig = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, any> }));

vi.mock("#nitro/virtual/runtime-config", () => virtualRuntimeConfig);

import { applyEnv, useRuntimeConfig } from "../../src/runtime/internal/runtime-config.ts";

describe("env utils", () => {
  describe("applyEnv", () => {
    const tests = [
      {
        config: { a: "1", b: "2" },
        env: { NITRO_A: "123" },
        expected: { a: "123", b: "2" },
      },
      {
        config: { feature: { options: { option1: "original", option2: 123 } } },
        env: { NITRO_FEATURE_OPTIONS_OPTION1: "env" },
        expected: { feature: { options: { option1: "env", option2: 123 } } },
      },
    ];
    for (const test of tests) {
      it(`Config: ${JSON.stringify(test.config)} Env: { ${Object.entries(test.env)
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(" ")} }`, () => {
        for (const key in test.env) {
          process.env[key] = test.env[key as keyof typeof test.env] as string;
        }
        expect(applyEnv(test.config, { prefix: "NITRO_" })).toEqual(test.expected);
        for (const key in test.env) {
          delete process.env[key];
        }
      });
    }

    it("skips nitro.routeRules while still applying sibling and top-level config", () => {
      const routeRulesTarget = { "/api/**": { headers: { "cache-control": "no-store" } } };
      const routeRules = new Proxy(routeRulesTarget, {
        ownKeys() {
          throw new Error("should not traverse nitro.routeRules");
        },
      });
      process.env.NITRO_NITRO_ROUTE_RULES = '{"/override":{}}';
      process.env.NITRO_NITRO_OPEN_API_ROUTE = "/custom-openapi.json";
      process.env.NITRO_ROUTE_RULES_CUSTOM = "overridden";
      try {
        const config = {
          routeRules: { custom: "initial" },
          nitro: { openAPI: { route: "/_openapi.json" }, routeRules },
        };
        applyEnv(config, { prefix: "NITRO_" });
        expect(config.nitro.routeRules).toBe(routeRules);
        expect(routeRulesTarget).toEqual({
          "/api/**": { headers: { "cache-control": "no-store" } },
        });
        expect(config.nitro.openAPI.route).toBe("/custom-openapi.json");
        expect(config.routeRules.custom).toBe("overridden");
      } finally {
        delete process.env.NITRO_NITRO_ROUTE_RULES;
        delete process.env.NITRO_NITRO_OPEN_API_ROUTE;
        delete process.env.NITRO_ROUTE_RULES_CUSTOM;
      }
    });
  });

  describe("env expansion", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      (useRuntimeConfig as any)._cached = undefined;
    });

    it("expands placeholders in config values and env overrides", () => {
      vi.stubEnv("MAIL_SCHEME", "http");
      vi.stubEnv("MAIL_HOST", "localhost");
      vi.stubEnv("NITRO_TARGET", "{{MAIL_HOST}}");
      expect(
        applyEnv(
          {
            mail: "{{MAIL_SCHEME}}://{{MAIL_HOST}}:{{MAIL_PORT:-3366}}",
            nested: { host: "{{ MAIL_HOST }}" },
            target: "",
          },
          { prefix: "NITRO_" }
        )
      ).toEqual({
        mail: "http://localhost:3366",
        nested: { host: "localhost" },
        target: "localhost",
      });
    });

    it("throws for unset variables without a default", () => {
      expect(() => applyEnv({ nested: { mail: "{{MAIL_HOST}}" } }, { prefix: "NITRO_" })).toThrow(
        'Environment variable `MAIL_HOST` used in runtime config "nested_mail" is not set.'
      );
    });

    it("does not expand route rules", () => {
      const config = {
        nitro: { routeRules: { "/{{MAIL_HOST}}": { redirect: "/{{MAIL_HOST}}" } } },
      };
      expect(applyEnv(config, { prefix: "NITRO_" })).toEqual(config);
    });

    it("is disabled with `nitro.envExpansion: false`", () => {
      virtualRuntimeConfig.runtimeConfig = {
        mail: "{{MAIL_HOST}}",
        nitro: { envExpansion: false },
      };
      expect(useRuntimeConfig().mail).toBe("{{MAIL_HOST}}");
    });

    it("is disabled with NITRO_ENV_EXPANSION=false", () => {
      virtualRuntimeConfig.runtimeConfig = { mail: "{{MAIL_HOST}}" };
      vi.stubEnv("NITRO_ENV_EXPANSION", "false");
      expect(useRuntimeConfig().mail).toBe("{{MAIL_HOST}}");
    });

    it("applies to useRuntimeConfig()", () => {
      virtualRuntimeConfig.runtimeConfig = { mail: "{{MAIL_HOST}}" };
      vi.stubEnv("MAIL_HOST", "http://localhost");
      expect(useRuntimeConfig()).toEqual({ mail: "http://localhost" });
    });
  });
});
