import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The e2e specs check the store's real CORS from the app's page. With any route set, Playwright answers
// every CORS preflight itself, so a route anywhere in e2e would hide what the store answers.

const UI_TESTS = fileURLToPath(new URL("../../ui-tests/", import.meta.url));
const E2E = path.join(UI_TESTS, "e2e");

/** Every file in ui-tests/e2e, and every ui-tests file they import, at any depth (the mock among them, if one did). */
function e2eFiles(): string[] {
  const files = readdirSync(E2E, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .map((name) => path.join(E2E, name));
  for (let at = 0; at < files.length; at += 1) {
    const file = files[at] ?? "";
    for (const [, target] of readFileSync(file, "utf8").matchAll(/(?:from|import\(?)\s*"(\.{1,2}\/[^"]+)"/g)) {
      const imported = path.resolve(path.dirname(file), target ?? "");
      if (imported.startsWith(UI_TESTS) && !files.includes(imported)) {
        files.push(imported);
      }
    }
  }
  return files;
}

test("no e2e spec or helper, nor any ui-tests file they import, routes requests, so the store's own CORS answers every preflight", () => {
  const files = e2eFiles();
  assert.ok(files.includes(path.join(E2E, "support.ts")), "reads ui-tests/e2e");
  assert.ok(files.includes(path.join(UI_TESTS, "ports.ts")), "follows their imports");
  for (const file of files) {
    assert.doesNotMatch(
      readFileSync(file, "utf8"),
      /\.route(FromHAR)?\(/,
      `${path.relative(UI_TESTS, file)} routes requests: with any route set, Playwright answers CORS preflights itself and hides the store's real CORS`,
    );
  }
});
