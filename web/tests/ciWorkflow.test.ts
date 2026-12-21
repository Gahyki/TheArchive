import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const ci = readFileSync(path.join(REPO, ".github/workflows/ci.yml"), "utf8");

const GRADLE_JOBS = ["kotlin", "e2e", "native"];
const METADATA = `\${{ hashFiles('gradle/verification-metadata.xml') }}`;
const BUILD_FILES =
  `\${{ hashFiles('*.gradle.kts', '*/build.gradle.kts', 'gradle.properties', 'gradle/libs.versions.toml', 'gradle/wrapper/gradle-wrapper.properties') }}`;
const CACHE_STEP = /^ {6}- uses: actions\/cache(?:\/restore)?@/m;

// A job's steps, each from its "- " line to the next; the job ends at the next line indented as little as its name.
function steps(name: string): string[] {
  const lines = ci.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  assert.ok(start >= 0, `ci.yml has a ${name} job`);
  const end = lines.findIndex((line, at) => at > start && /^ {0,2}\S/.test(line));
  return lines
    .slice(start, end < 0 ? undefined : end)
    .join("\n")
    .split(/\n(?= {6}- )/)
    .slice(1);
}

function field(step: string, name: string): string | undefined {
  return step.match(new RegExp(`^ +(?:- )?${name}: (.+)$`, "m"))?.[1];
}

test("the Gradle jobs cache Gradle's home where the step before sets it", () => {
  for (const name of GRADLE_JOBS) {
    const all = steps(name);
    assert.ok(!all.some((step) => /cache: gradle/.test(step)), name);
    const home = all.findIndex((step) => field(step, "run") === 'echo "GRADLE_USER_HOME=$RUNNER_TEMP/gradle" >> "$GITHUB_ENV"');
    const first = all.findIndex((step) => CACHE_STEP.test(step));
    assert.ok(home >= 0 && home < first, name);
    const [wrapper = "", caches = "", ...more] = all.filter((step) => CACHE_STEP.test(step));
    assert.equal(more.length, 0, name);
    assert.equal(field(wrapper, "path"), `\${{ runner.temp }}/gradle/wrapper`, name);
    assert.equal(field(wrapper, "key"), `gradle-wrapper-\${{ runner.os }}-\${{ hashFiles('gradle/wrapper/gradle-wrapper.properties') }}`, name);
    assert.equal(field(caches, "path"), `\${{ runner.temp }}/gradle/caches`, name);
  }
});

test("the Gradle jobs' caches start empty when the verification metadata changes, the native job's whenever a build file does", () => {
  for (const name of GRADLE_JOBS) {
    const caches = steps(name).filter((step) => CACHE_STEP.test(step))[1] ?? "";
    const prefix = `${name === "native" ? "gradle-graalvm" : "gradle"}-\${{ runner.os }}-${METADATA}-`;
    assert.equal(field(caches, "key"), prefix + BUILD_FILES, name);
    // The pins check sees every artifact only from an empty Gradle home, so the native job's copy never falls back.
    assert.equal(field(caches, "restore-keys"), name === "native" ? undefined : prefix, name);
    // Only kotlin saves the Temurin jobs' copy: its build reads all e2e's does.
    assert.equal(/^ {6}- uses: actions\/cache\/restore@/m.test(caches), name === "e2e", name);
  }
});

test("only the native job's setup steps come before its pins check, so an empty cache leaves it an empty Gradle home", () => {
  const all = steps("native");
  const pins = all.findIndex((step) => step.replace(/^[ \t]*#.*$/gm, "").includes("--write-verification-metadata sha256 --dry-run"));
  assert.ok(pins >= 0, "the native job has a pins check");
  // Each by its action, or else its command.
  assert.deepEqual(
    all.slice(0, pins).map((step) => field(step, "uses")?.replace(/@.*$/, "") ?? field(step, "run")),
    [
      "actions/checkout",
      "graalvm/setup-graalvm",
      'echo "GRADLE_USER_HOME=$RUNNER_TEMP/gradle" >> "$GITHUB_ENV"',
      "actions/cache",
      "actions/cache",
      "actions/setup-node",
    ],
  );
});
