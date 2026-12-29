import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { webSecurityHeaders } from "../csp.js";

// vercel.json is what production serves. Its web headers are web/csp.ts's with no store, and it
// names no origin, so a store or tunnel host can't be committed there.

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

const config = JSON.parse(readFileSync(path.join(REPO, "vercel.json"), "utf8")) as VercelConfig;
const web = config.services.web as Service;

test("vercel.json is the only Vercel config file: Vercel refused a vercel.ts whose headers a function gave", () => {
  assert.deepEqual(
    readdirSync(REPO).filter((file) => /^(vercel|now)\.[A-Za-z]+$/.test(file)),
    ["vercel.json"],
  );
});

// archive.gahyki.com's headers on /, besides Vercel's own, read on 2026-12-29.
const SERVED = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};

test("the web's headers on every path are webSecurityHeaders(null), exactly, and the ones archive.gahyki.com already serves", () => {
  const rules = web.headers ?? [];
  assert.deepEqual(
    rules.map((rule) => rule.source),
    ["/(.*)", "/assets/(.+)"],
  );
  const every = rules[0]?.headers ?? [];
  assert.deepEqual(webSecurityHeaders(null), SERVED);
  assert.deepEqual(Object.fromEntries(every.map((header) => [header.key, header.value])), SERVED);
  assert.equal(every.length, Object.keys(SERVED).length);
  assert.deepEqual(rules[1]?.headers, [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }]);
});

test("no header names an origin: only 'self', 'none' and data: are sources", () => {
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

test("/api and /api/(.*) go to the api before the web's catch-all; the web's build is today's, with no fallback page", () => {
  const build = Object.fromEntries(Object.entries(web).filter(([key]) => key !== "headers"));
  assert.deepEqual(Object.keys(config).sort(), ["$schema", "git", "rewrites", "services"]);
  assert.deepEqual(config.rewrites, [
    { source: "/api", destination: { service: "api" } },
    { source: "/api/(.*)", destination: { service: "api" } },
    { source: "/(.*)", destination: { service: "web" } },
  ]);
  assert.deepEqual(Object.keys(config.services).sort(), ["api", "web"]);
  assert.deepEqual(build, {
    root: "./",
    framework: "vite",
    installCommand: "npm ci --include=dev",
    buildCommand: "npm run build && bash scripts/check-web-build.sh dist",
    outputDirectory: "dist",
  });
});

test("the api is api/Dockerfile on the Container runtime", () => {
  assert.deepEqual(config.services.api, { root: "./", runtime: "container", entrypoint: "api/Dockerfile" });
});

test("only main deploys, and Vercel's local folder stays out of git", () => {
  assert.deepEqual(config.git, { deploymentEnabled: { "**": false, main: true } });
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
