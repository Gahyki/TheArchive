import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { webSecurityHeaders } from "../csp.js";

// vercel.ts is what production serves, run at build time. Its web headers are web/csp.ts's with the
// ARCHIVE_STORE_URL setting, or with no store when it is unset. It names no origin itself, so a store or
// tunnel host can't be committed there.

const REPO = fileURLToPath(new URL("../../", import.meta.url));

type Header = { key: string; value: string };
type HeaderRule = { source: string; headers: Header[] };
type Service = Record<string, unknown> & { headers?: HeaderRule[] };
type VercelConfig = {
  git?: unknown;
  headers?: HeaderRule[];
  rewrites?: unknown;
  services: Record<string, Service>;
};

// Vercel's loader takes default, else config (compile-vercel-config.ts in its CLI).
const LOADER = `
import { pathToFileURL } from "node:url";
const loaded = await import(pathToFileURL(process.argv[1]).href);
const config = "default" in loaded ? loaded.default : "config" in loaded ? loaded.config : loaded;
process.stdout.write(JSON.stringify({ keys: Object.keys(loaded), config }));
`;

/** vercel.ts in a fresh Node, as Vercel's build loads it, with only PATH and these settings in its env. */
function load(env: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", LOADER, path.join(REPO, "vercel.ts")], {
    cwd: REPO,
    env: { PATH: process.env.PATH ?? "", ...env },
    encoding: "utf8",
  });
}

function deployed(env: Record<string, string> = {}): VercelConfig {
  const run = load(env);
  assert.equal(run.status, 0, run.stderr);
  const { keys, config } = JSON.parse(run.stdout) as { keys: string[]; config: VercelConfig };
  assert.deepEqual(keys, ["config"]);
  return config;
}

let unsetConfig: VercelConfig | undefined;
const unset = () => {
  unsetConfig ??= deployed();
  return unsetConfig;
};

const webRules = (config: VercelConfig) => config.services.web?.headers ?? [];

/** The config with the web's headers on every path left out. */
function withoutEveryPathHeaders(config: VercelConfig): VercelConfig {
  const copy = structuredClone(config);
  const rule = webRules(copy)[0];
  if (rule) {
    rule.headers = [];
  }
  return copy;
}

test("vercel.ts is the only Vercel config file, and it exports only config", () => {
  assert.deepEqual(
    readdirSync(REPO).filter((file) => /^(vercel|now)\.[A-Za-z]+$/.test(file)),
    ["vercel.ts"],
  );
  deployed();
});

test("unset or blank, the web's headers on every path are webSecurityHeaders(null), exactly", () => {
  const rules = webRules(unset());
  assert.deepEqual(
    rules.map((rule) => rule.source),
    ["/(.*)", "/assets/(.+)"],
  );
  const every = rules[0]?.headers ?? [];
  assert.deepEqual(Object.fromEntries(every.map((header) => [header.key, header.value])), webSecurityHeaders(null));
  assert.equal(every.length, Object.keys(webSecurityHeaders(null)).length);
  assert.deepEqual(rules[1]?.headers, [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }]);
  for (const blank of ["", "  "]) {
    assert.deepEqual(deployed({ ARCHIVE_STORE_URL: blank }), unset(), JSON.stringify(blank));
  }
});

test("no header names an origin: only 'self', 'none' and data: are sources", () => {
  const config = unset();
  const all = [...(config.headers ?? []), ...Object.values(config.services).flatMap((service) => service.headers ?? [])];
  for (const { key, value } of all.flatMap((rule) => rule.headers)) {
    if (key.toLowerCase() === "content-security-policy") {
      for (const directive of value.split(";")) {
        const [, ...sources] = directive.trim().split(/\s+/);
        for (const source of sources) {
          assert.ok(["'self'", "'none'", "data:"].includes(source), `${key}: ${directive.trim()}`);
        }
      }
    } else {
      assert.doesNotMatch(value, /:\/\/|[A-Za-z0-9-]\.[A-Za-z]/, key);
    }
  }
});

/** A CSP's directives in order, each name to its sources. */
function directives(headers: Record<string, string>): [string, string][] {
  return (headers["Content-Security-Policy"] ?? "").split(";").map((directive) => {
    const [name = "", ...sources] = directive.trim().split(/\s+/);
    return [name, sources.join(" ")];
  });
}

test("with a store, its origin is a source for images, media and fetches only; an https store also upgrades insecure requests", () => {
  const none = webSecurityHeaders(null);
  for (const [storeUrl, origin, upgrade] of [
    ["http://127.0.0.1:4302/base?x=1", "http://127.0.0.1:4302", false],
    ["https://store.example.com/base", "https://store.example.com", true],
  ] as const) {
    const headers = webSecurityHeaders(storeUrl);
    const expected = new Map(directives(none));
    expected.set("img-src", `'self' data: ${origin}`);
    expected.set("media-src", `'self' ${origin}`);
    expected.set("connect-src", `'self' ${origin}`);
    if (upgrade) {
      expected.set("upgrade-insecure-requests", "");
    }
    assert.deepEqual(directives(headers), [...expected], storeUrl);
    assert.deepEqual({ ...headers, "Content-Security-Policy": "" }, { ...none, "Content-Security-Policy": "" }, storeUrl);
  }
});

test("with ARCHIVE_STORE_URL set, the deployed headers are webSecurityHeaders of the store's origin, and nothing else changes", () => {
  for (const [value, origin] of [
    ["https://store.example.com/", "https://store.example.com"],
    [" https://Store.Example.com:8443 ", "https://store.example.com:8443"],
  ] as const) {
    const config = deployed({ ARCHIVE_STORE_URL: value });
    const every = webRules(config)[0]?.headers ?? [];
    assert.deepEqual(Object.fromEntries(every.map((header) => [header.key, header.value])), webSecurityHeaders(origin), value);
    assert.equal(every.length, Object.keys(webSecurityHeaders(origin)).length, value);
    assert.deepEqual(withoutEveryPathHeaders(config), withoutEveryPathHeaders(unset()), value);
  }
});

test("Vercel's build env (VERCEL, VERCEL_ENV, CI, NODE_ENV) changes nothing", () => {
  const build = { VERCEL: "1", VERCEL_ENV: "production", CI: "1", NODE_ENV: "production" };
  assert.deepEqual(deployed(build), unset());
  const store = { ARCHIVE_STORE_URL: "https://store.example.com" };
  assert.deepEqual(deployed({ ...build, ...store }), deployed(store));
});

test("the project's other settings never reach the config", () => {
  const marker = "https://secret-marker.example.com";
  const names = [
    "DATABASE_URL",
    "ARCHIVE_GRANT_PRIVATE_KEY",
    "ARCHIVE_SESSION_SECRET",
    "ARCHIVE_OIDC_CLIENT_SECRET",
    "ARCHIVE_OIDC_ISSUER",
    "ARCHIVE_STORE_INTERNAL_URL",
    "ARCHIVE_WEB_ORIGINS",
    "HOST",
    "PORT",
  ];
  const env = Object.fromEntries(names.map((name) => [name, marker]));
  assert.deepEqual(deployed(env), unset());
});

test("a bad ARCHIVE_STORE_URL stops the build with a fixed sentence that never holds the value", () => {
  for (const [value, parts] of [
    ["http://bad-store.example.net", ["bad-store"]],
    ["https://127.0.0.1:4302", ["127.0.0.1", ":4302"]],
    ["https://u:fake-pw@bad-store.example.net/x?y=1", ["fake-pw", "bad-store", "y=1"]],
    ["not-a-url-marker", ["not-a-url-marker"]],
  ] as const) {
    const run = load({ ARCHIVE_STORE_URL: value });
    assert.notEqual(run.status, 0, value);
    assert.match(run.stderr, /\bError: ARCHIVE_STORE_URL must be /, value);
    for (const part of parts) {
      assert.ok(!run.stderr.includes(part) && !run.stdout.includes(part), `${value}: ${part}`);
    }
  }
});

test("only vercel.ts reads the env, and only ARCHIVE_STORE_URL; it imports only web/deployedStore.ts, in any form of import, and no origin is written in", () => {
  const files = ["vercel.ts", "web/deployedStore.ts", "web/csp.ts"];
  const sources = files.map((file) => [file, readFileSync(path.join(REPO, file), "utf8")] as const);
  const found = (pattern: RegExp) => sources.flatMap(([file, text]) => [...text.matchAll(pattern)].map((match) => `${file}: ${match[0]}`));
  assert.deepEqual(found(/\bprocess\b[\w.$[\]"'`]*/g), ["vercel.ts: process.env.ARCHIVE_STORE_URL"]);
  assert.deepEqual(found(/\bimport\b[^;]*|\bfrom\s*["'][^"']*["']/g), [
    'vercel.ts: import { deployedWebHeaders } from "./web/deployedStore.ts"',
    'web/deployedStore.ts: import { webSecurityHeaders } from "./csp.js"',
  ]);
  assert.deepEqual(found(/\brequire\b|\bglobalThis\b/g), []);
  assert.deepEqual(found(/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'`):]*/g), ["web/deployedStore.ts: https://store.example.com"]);
});

test("/api and /api/(.*) go to the api before the web's catch-all; the web's build is today's, with no fallback page", () => {
  const config = unset();
  const web = Object.fromEntries(Object.entries(config.services.web ?? {}).filter(([key]) => key !== "headers"));
  assert.deepEqual(Object.keys(config).sort(), ["git", "rewrites", "services"]);
  assert.deepEqual(config.rewrites, [
    { source: "/api", destination: { service: "api" } },
    { source: "/api/(.*)", destination: { service: "api" } },
    { source: "/(.*)", destination: { service: "web" } },
  ]);
  assert.deepEqual(Object.keys(config.services).sort(), ["api", "web"]);
  assert.deepEqual(web, {
    root: "./",
    framework: "vite",
    installCommand: "npm ci --include=dev",
    buildCommand: "npm run build && bash scripts/check-web-build.sh dist",
    outputDirectory: "dist",
  });
});

test("the api is api/Dockerfile on the Container runtime", () => {
  assert.deepEqual(unset().services.api, { root: "./", runtime: "container", entrypoint: "api/Dockerfile" });
});

test("only main deploys, and Vercel's local folder stays out of git", () => {
  assert.deepEqual(unset().git, { deploymentEnabled: { "**": false, main: true } });
  assert.ok(readFileSync(path.join(REPO, ".gitignore"), "utf8").split("\n").includes(".vercel/"));
});

test("the web build puts no setting in the app: web/src reads no import.meta.env", () => {
  // Vercel gives the web build every project setting, DATABASE_URL included.
  const src = path.join(REPO, "web/src");
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((file) => /\.(ts|tsx)$/.test(file));
  assert.ok(files.length > 20, "found too few files");
  for (const file of files) {
    assert.doesNotMatch(readFileSync(path.join(src, file), "utf8"), /import\.meta\s*(\?\.|\.|\[)\s*["'`]?env\b/, file);
  }
  assert.doesNotMatch(readFileSync(path.join(REPO, "web/index.html"), "utf8"), /%[A-Z_]+%/);
  assert.doesNotMatch(readFileSync(path.join(REPO, "vite.config.ts"), "utf8"), /\b(define|envPrefix)\s*:/);
});
