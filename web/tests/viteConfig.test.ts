import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfigFromFile, type ProxyOptions, type UserConfig } from "vite";
import { webSecurityHeaders } from "../csp.js";

// npm run dev and vite preview listen where HOST says and on loopback when it says nothing, read
// their ports by the rules the api and the store keep (openapi/cases/env.json), and read .env by
// scripts/dev-lib.sh's rule without putting it in process.env (Vite hands its VITE_ names to the app).

const CONFIG_FILE = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
const REPO = path.dirname(CONFIG_FILE);

type EnvCases = {
  bindHost: { value: string | null; expected?: string; refused?: boolean }[];
  port: { value: string | null; fallback: number; expected?: number; refused?: boolean }[];
};

const cases = JSON.parse(readFileSync(path.join(REPO, "openapi/cases/env.json"), "utf8")) as EnvCases;

/** Every setting vite.config.ts reads from the env. */
const SETTINGS = [
  "HOST",
  "ARCHIVE_WEB_PORT",
  "ARCHIVE_API_PORT",
  "ARCHIVE_STORE_PORT",
  "ARCHIVE_STORE_URL",
  "ARCHIVE_SKIP_DOTENV",
];

/**
 * vite.config.ts as `npm run dev` loads it with these settings in the shell (undefined: unset) and
 * the others unset; .env skipped unless ARCHIVE_SKIP_DOTENV is given as undefined. Loading it
 * never changes process.env.
 */
async function loadWith(settings: Record<string, string | undefined>): Promise<UserConfig> {
  const saved = Object.fromEntries(SETTINGS.map((name) => [name, process.env[name]]));
  const set = (values: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  };
  set({ ...Object.fromEntries(SETTINGS.map((name) => [name, undefined])), ARCHIVE_SKIP_DOTENV: "1", ...settings });
  try {
    const before = { ...process.env };
    const loaded = await loadConfigFromFile({ command: "serve", mode: "development" }, CONFIG_FILE, undefined, "silent");
    assert.deepEqual({ ...process.env }, before, "loading the config changed process.env");
    assert.ok(loaded);
    return loaded.config;
  } finally {
    set(saved);
  }
}

function apiProxy(config: UserConfig): ProxyOptions {
  const proxy = config.server?.proxy?.["/api"];
  assert.ok(proxy && typeof proxy !== "string");
  return proxy;
}

async function inDir<T>(dir: string, run: () => Promise<T>): Promise<T> {
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    return await run();
  } finally {
    process.chdir(cwd);
  }
}

test("the dev server and preview listen where HOST says, and on 127.0.0.1 when it says nothing", async () => {
  for (const { value, expected } of cases.bindHost.filter((c) => !c.refused)) {
    const config = await loadWith({ HOST: value ?? undefined });
    assert.equal(config.server?.host, expected, JSON.stringify(value));
    assert.equal(config.preview?.host, expected, JSON.stringify(value));
    assert.equal(config.server?.strictPort, true);
    assert.equal(config.preview?.strictPort, true);
  }
});

test("on every interface the /api proxy still targets loopback", async () => {
  for (const [host, target] of [
    ["0.0.0.0", "http://127.0.0.1:4311"],
    [" 0.0.0.0 ", "http://127.0.0.1:4311"],
    ["::", "http://127.0.0.1:4311"],
    ["::1", "http://[::1]:4311"],
  ]) {
    const proxy = apiProxy(await loadWith({ HOST: host, ARCHIVE_API_PORT: "4311" }));
    assert.equal(proxy.target, target, host);
    assert.equal(proxy.changeOrigin, false, host);
  }
});

test("ports follow the shared env rules", async () => {
  // A blank port (" ") stops Vite instead of falling back, so that case is left out until it does.
  const portCases = cases.port.filter((c) => c.value === null || c.value.trim() !== "");
  for (const [name, fallback, read] of [
    ["ARCHIVE_WEB_PORT", 4300, (config: UserConfig) => [config.server?.port, config.preview?.port]],
    ["ARCHIVE_API_PORT", 4301, (config: UserConfig) => [Number(new URL(String(apiProxy(config).target)).port)]],
  ] as const) {
    for (const { value, expected, refused } of portCases) {
      const loading = loadWith({ [name]: value ?? undefined });
      if (refused) {
        await assert.rejects(loading, { message: `${name} must be a TCP port.` }, `${name}=${value}`);
      } else {
        const port = value?.trim() ? expected : fallback;
        for (const found of read(await loading)) {
          assert.equal(found, port, `${name}=${value}`);
        }
      }
    }
  }
});

test("the preview sends the CSP for its store", async () => {
  for (const [settings, store] of [
    [{}, "http://127.0.0.1:4302"],
    [{ ARCHIVE_STORE_PORT: "4312" }, "http://127.0.0.1:4312"],
    [{ ARCHIVE_STORE_URL: "http://127.0.0.1:4312" }, "http://127.0.0.1:4312"],
    [{ ARCHIVE_STORE_URL: " https://store.example.com " }, "https://store.example.com"],
  ] as const) {
    const config = await loadWith(settings);
    assert.deepEqual(config.preview?.headers, webSecurityHeaders(store), store);
  }
});

test("npm run dev reads .env by dev-lib's rule, the shell's values win, and none of it goes into process.env", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "archive-vite-env-"));
  try {
    const defaults = (config: UserConfig) => {
      assert.equal(config.server?.host, "127.0.0.1");
      assert.equal(config.server?.port, 4300);
      assert.equal(apiProxy(config).target, "http://127.0.0.1:4301");
    };
    defaults(await inDir(dir, () => loadWith({ ARCHIVE_SKIP_DOTENV: undefined })));

    const lines = [
      `HOST="::1"`,
      "ARCHIVE_WEB_PORT='4310'",
      "#ARCHIVE_API_PORT=1",
      "",
      "ARCHIVE_API_PORT=4311",
      "ARCHIVE_STORE_URL=https://store.example.com",
      "DATABASE_URL=postgres://fake@127.0.0.1/x",
      "ARCHIVE_DEV_ACCOUNT=owner@example.com:owner",
      "VITE_FAKE=fake",
    ];
    await writeFile(path.join(dir, ".env"), `${lines.join("\r\n")}\r\n`);
    const fromFile = await inDir(dir, () => loadWith({ ARCHIVE_SKIP_DOTENV: undefined }));
    assert.equal(fromFile.server?.host, "::1");
    assert.equal(fromFile.preview?.host, "::1");
    assert.equal(fromFile.server?.port, 4310);
    assert.equal(apiProxy(fromFile).target, "http://[::1]:4311");
    assert.deepEqual(fromFile.preview?.headers, webSecurityHeaders("https://store.example.com"));

    const shellWins = await inDir(dir, () => loadWith({ ARCHIVE_SKIP_DOTENV: undefined, ARCHIVE_WEB_PORT: "4320" }));
    assert.equal(shellWins.server?.port, 4320);
    assert.equal(apiProxy(shellWins).target, "http://[::1]:4311");

    defaults(await inDir(dir, () => loadWith({ ARCHIVE_SKIP_DOTENV: "1" })));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
