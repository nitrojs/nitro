import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { build, createNitro, prepare, prerender } from "nitro/builder";

const ENV_KEY = "NITRO_PRERENDER_DOTENV_SITE_URL";
const tempDirs: string[] = [];
let originalEnvValue: string | undefined;
let originalTrackedInC12 = false;

function getC12DotenvSet() {
  const registry = (
    globalThis as { __c12_dotenv_vars__?: Map<Record<string, unknown>, Set<string>> }
  ).__c12_dotenv_vars__;
  return registry?.get(process.env);
}

beforeEach(() => {
  originalEnvValue = process.env[ENV_KEY];
  originalTrackedInC12 = getC12DotenvSet()?.has(ENV_KEY) ?? false;
  delete process.env[ENV_KEY];
  getC12DotenvSet()?.delete(ENV_KEY);
});

afterEach(async () => {
  if (originalEnvValue === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = originalEnvValue;
  }
  const c12Set = getC12DotenvSet();
  if (c12Set) {
    if (originalTrackedInC12) {
      c12Set.add(ENV_KEY);
    } else {
      c12Set.delete(ENV_KEY);
    }
  }
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function createFixtureDir() {
  const rootDir = await mkdtemp(join(tmpdir(), "nitro-prerender-dotenv-"));
  tempDirs.push(rootDir);
  await writeFile(join(rootDir, ".env"), `${ENV_KEY}=http://from-dotenv\n`);
  await writeFile(join(rootDir, ".env.local"), `${ENV_KEY}=http://localhost:3000\n`);
  await writeFile(join(rootDir, ".env.production"), `${ENV_KEY}=https://example.com\n`);
  await writeFile(
    join(rootDir, "nitro.config.ts"),
    `export default defineNitroConfig({
  $prerender: {
    runtimeConfig: {
      prerenderSiteUrl: process.env[${JSON.stringify(ENV_KEY)}] || "unset",
    },
  },
});
`
  );
  await writeFile(
    join(rootDir, "routes-index.mjs"),
    `export default () => \`site: \${process.env[${JSON.stringify(ENV_KEY)}] ?? "unset"}\`;\n`
  );
  return rootDir;
}

describe("prerender dotenv", () => {
  it("preserves parent custom dotenv file instead of overwriting with .env.local", async () => {
    const rootDir = await createFixtureDir();
    let prerenderRuntimeSiteUrl: string | undefined;

    const nitro = await createNitro(
      {
        rootDir,
        preset: "node-server",
        serverDir: false,
        handlers: [{ route: "/", handler: join(rootDir, "routes-index.mjs") }],
        prerender: { crawlLinks: false, routes: ["/"] },
      },
      { dotenv: { fileName: ".env.production" } }
    );
    nitro.hooks.hook("prerender:init", (nitroRenderer) => {
      prerenderRuntimeSiteUrl = nitroRenderer.options.runtimeConfig.prerenderSiteUrl as string;
    });

    try {
      expect(process.env[ENV_KEY]).toBe("https://example.com");
      await prepare(nitro);
      await prerender(nitro);
      await build(nitro);
    } finally {
      await nitro.close();
    }

    expect(process.env[ENV_KEY]).toBe("https://example.com");
    expect(prerenderRuntimeSiteUrl).toBe("https://example.com");
    expect(await readFile(join(nitro.options.output.publicDir, "index"), "utf8")).toBe(
      "site: https://example.com"
    );
  }, 120_000);

  it("does not load .env or .env.local during prerender when parent sets dotenv: false", async () => {
    const rootDir = await createFixtureDir();

    const nitro = await createNitro(
      {
        rootDir,
        preset: "node-server",
        serverDir: false,
        handlers: [{ route: "/", handler: join(rootDir, "routes-index.mjs") }],
        prerender: { crawlLinks: false, routes: ["/"] },
      },
      { dotenv: false }
    );

    try {
      expect(process.env[ENV_KEY]).toBeUndefined();
      await prepare(nitro);
      await prerender(nitro);
      await build(nitro);
    } finally {
      await nitro.close();
    }

    expect(process.env[ENV_KEY]).toBeUndefined();
    expect(await readFile(join(nitro.options.output.publicDir, "index"), "utf8")).toBe(
      "site: unset"
    );
  }, 120_000);

  it("preserves parent multi-file dotenv precedence during prerender", async () => {
    const rootDir = await createFixtureDir();

    const nitro = await createNitro(
      {
        rootDir,
        preset: "node-server",
        serverDir: false,
        handlers: [{ route: "/", handler: join(rootDir, "routes-index.mjs") }],
        prerender: { crawlLinks: false, routes: ["/"] },
      },
      { dotenv: { fileName: [".env", ".env.local", ".env.production"] } }
    );

    try {
      expect(process.env[ENV_KEY]).toBe("https://example.com");
      await prepare(nitro);
      await prerender(nitro);
      await build(nitro);
    } finally {
      await nitro.close();
    }

    expect(process.env[ENV_KEY]).toBe("https://example.com");
    expect(await readFile(join(nitro.options.output.publicDir, "index"), "utf8")).toBe(
      "site: https://example.com"
    );
  }, 120_000);

  it("keeps default parent dotenv values and prerender:config hook env overrides", async () => {
    const rootDir = await createFixtureDir();

    const nitro = await createNitro({
      rootDir,
      preset: "node-server",
      serverDir: false,
      handlers: [{ route: "/", handler: join(rootDir, "routes-index.mjs") }],
      prerender: { crawlLinks: false, routes: ["/"] },
    });
    nitro.hooks.hook("prerender:config", () => {
      process.env[ENV_KEY] = "https://override.example.com";
    });

    try {
      expect(process.env[ENV_KEY]).toBe("http://localhost:3000");
      await prepare(nitro);
      await prerender(nitro);
      await build(nitro);
    } finally {
      await nitro.close();
    }

    expect(process.env[ENV_KEY]).toBe("https://override.example.com");
    expect(await readFile(join(nitro.options.output.publicDir, "index"), "utf8")).toBe(
      "site: https://override.example.com"
    );
  }, 120_000);
});
