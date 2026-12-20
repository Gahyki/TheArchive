import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const ci = readFileSync(path.join(REPO, ".github/workflows/ci.yml"), "utf8");

// A job's lines, up to the next line indented as little as a job's name.
function job(name: string): string {
  const lines = ci.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  assert.ok(start >= 0, `ci.yml has a ${name} job`);
  const end = lines.findIndex((line, at) => at > start && /^ {0,2}\S/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

test("the Gradle jobs' cache starts empty when the verification metadata changes", () => {
  for (const name of ["kotlin", "e2e", "native"]) {
    const steps = job(name);
    assert.doesNotMatch(steps, /cache: gradle/, name);
    const restores = [...steps.matchAll(/^\s+restore-keys: (.+)$/gm)].map((found) => found[1] ?? "");
    assert.equal(restores.length, 1, name);
    const restore = restores[0] ?? "";
    assert.match(
      restore,
      /^gradle(?:-graalvm)?-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('gradle\/verification-metadata\.xml'\) \}\}-$/,
      name,
    );
    assert.ok(steps.includes(`key: ${restore}$`), name);
  }
});
