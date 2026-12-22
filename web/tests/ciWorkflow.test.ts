import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const read = (file: string) => readFileSync(path.join(REPO, file), "utf8");
const ci = read(".github/workflows/ci.yml");

const JOBS = ["leaks", "kotlin", "web", "e2e", "native"];
const GRADLE_JOBS = ["kotlin", "e2e", "native"];
const METADATA = `\${{ hashFiles('gradle/verification-metadata.xml') }}`;
const BUILD_FILES =
  `\${{ hashFiles('*.gradle.kts', '*/build.gradle.kts', 'gradle.properties', 'gradle/libs.versions.toml', 'gradle/wrapper/gradle-wrapper.properties') }}`;
const CACHE_STEP = /^ {6}- uses: actions\/cache(?:\/restore)?@/m;
const UPLOAD_STEP = /^ +(?:- )?uses: actions\/upload-artifact@/m;
const PINNED_IMAGE = /@sha256:[0-9a-f]{64}\b/;
const E2E_RUN = `ARCHIVE_E2E=only bash scripts/ui.sh . ci 8600 8650 | tee "$RUNNER_TEMP/ui.out"`;
const NATIVE_RUN = `ARCHIVE_E2E=only ARCHIVE_E2E_NATIVE=1 bash scripts/ui.sh . native 8600 8650 | tee "$RUNNER_TEMP/ui.out"`;

// A job, from its name to the next line indented as little as its name.
function job(name: string): string {
  const lines = ci.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  assert.ok(start >= 0, `ci.yml has a ${name} job`);
  const end = lines.findIndex((line, at) => at > start && /^ {0,2}\S/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

// A job's steps, each from its "- " line to the next.
function steps(name: string): string[] {
  return job(name).split(/\n(?= {6}- )/).slice(1);
}

// A field's one-line value, or a block's lines without their indent.
function field(step: string, name: string): string | undefined {
  const block = step.match(new RegExp(`^( +)(?:- )?${name}: \\|\\n((?:\\1  .*(?:\\n|$))+)`, "m"));
  if (block) {
    return (block[2] ?? "").replace(new RegExp(`^${block[1]}  `, "gm"), "").trimEnd();
  }
  return step.match(new RegExp(`^ +(?:- )?${name}: (.+)$`, "m"))?.[1];
}

// What each step does: its run, or the action it uses without the pin.
function doings(name: string): string[] {
  return steps(name).map((step) => field(step, "run") ?? field(step, "uses")?.replace(/@.*/, "") ?? "");
}

// Each of expected is one of the job's steps, in this order, with others between allowed.
function assertInOrder(name: string, expected: string[]) {
  const all = doings(name);
  let from = 0;
  for (const doing of expected) {
    const at = all.indexOf(doing, from);
    assert.ok(at >= 0, `${name}, in order: ${doing}`);
    from = at + 1;
  }
}

const isFailureStep = (step: string) => field(step, "name") === "Logs" || UPLOAD_STEP.test(step);

test("CI runs on every push to main and every pull request, with a read-only token", () => {
  assert.ok(ci.includes("\non:\n  push:\n    branches: [main]\n  pull_request:\n\n"));
  assert.ok(ci.includes("\npermissions:\n  contents: read\n\n"));
  assert.equal(ci.match(/^ *permissions:/gm)?.length, 1, "no job asks for more");
  assert.deepEqual(
    [...ci.slice(ci.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1]),
    JOBS,
  );
});

test("every action CI uses is pinned by commit, and every image CI and the scripts pull by digest", () => {
  const uses = [...ci.matchAll(/^ +(?:- )?uses: (.+)$/gm)].map((match) => match[1] ?? "");
  assert.ok(uses.length > 0);
  for (const action of uses) {
    assert.match(action, /^[\w.-]+(?:\/[\w.-]+)+@[0-9a-f]{40} # v\d/, action);
  }
  const images = [...ci.matchAll(/^ +(?:image|container): (.+)$|\bdocker (?:create|pull|run)\b.*$/gm)].map((match) => match[0]);
  assert.ok(images.some((line) => /image: /.test(line)) && images.some((line) => /docker create /.test(line)), images.join("\n"));
  for (const image of images) {
    assert.match(image, PINNED_IMAGE, image);
  }
  // Each script's docker run, create or pull names one of its *_IMAGE, or the image it builds itself.
  const postgres = ci.match(/^ +image: (postgres:.+)$/m)?.[1];
  assert.ok(postgres);
  let commands = 0;
  for (const script of readdirSync(path.join(REPO, "scripts")).filter((file) => file.endsWith(".sh") && !file.endsWith(".test.sh"))) {
    const text = read(`scripts/${script}`).replace(/\\\n\s*/g, " ");
    const pinned = new Map(
      [...text.matchAll(/^([A-Z_]*_IMAGE)=(.*)$/gm)].map(([, name = "", image = ""]): [string, string] => [
        name,
        image.replace(/^(["'])(.*)\1$/, "$2"),
      ]),
    );
    for (const [name, image] of pinned) {
      assert.match(image, PINNED_IMAGE, `${script}: ${name}`);
      if (name === "POSTGRES_IMAGE" || /postgres:/.test(image)) {
        assert.equal(image, postgres, `${script}: ${name} is CI's Postgres`);
      }
    }
    const built = new Set([...text.matchAll(/\bdocker build\b.* -t "\$(\w+)"/g)].map(([, name]) => name));
    for (const [command] of text.matchAll(/\bdocker (?:create|pull|run)\b.*$/gm)) {
      commands += 1;
      const named = [...command.matchAll(/"\$(\w+)"/g)].filter(([, name = ""]) => pinned.has(name) || built.has(name));
      assert.equal(named.length, 1, `${script}: ${command}`);
    }
  }
  assert.ok(commands > 0);
});

test("no checkout leaves its token behind, and the leak guard's has every commit", () => {
  for (const name of JOBS) {
    const checkouts = steps(name).filter((step) => /uses: actions\/checkout@/.test(step));
    assert.equal(checkouts.length, 1, name);
    assert.equal(field(checkouts[0] ?? "", "persist-credentials"), "false", name);
  }
  assert.equal(field(steps("leaks")[0] ?? "", "fetch-depth"), "0");
});

test("the leaks job runs the guard, a parse of every script and every shell test, each even after one fails", () => {
  assert.deepEqual(doings("leaks"), [
    "actions/checkout",
    "bash scripts/check-no-leaks.sh .",
    `rc=0; for f in scripts/*.sh; do bash -n "$f" || rc=1; done; exit $rc`,
    `rc=0; for t in scripts/*.test.sh; do echo "== $t"; bash "$t" || rc=1; done; exit $rc`,
  ]);
});

test("the kotlin job checks the wrapper, then builds and runs every test with Postgres on loopback and ffmpeg", () => {
  const kotlin = job("kotlin");
  assert.match(kotlin, /^ {4}env:\n {6}ARCHIVE_TEST_DATABASE_URL: postgres:\/\/postgres@127\.0\.0\.1:5432\/postgres$/m);
  assert.match(kotlin, /^ {8}ports:\n {10}- 127\.0\.0\.1:5432:5432\n {8}options:/m);
  const ffmpeg = doings("kotlin").find((doing) => doing.includes("static-ffmpeg")) ?? "";
  assert.ok(ffmpeg.endsWith(`\necho "FFMPEG_PATH=$RUNNER_TEMP/ffmpeg" >> "$GITHUB_ENV"`), ffmpeg);
  assertInOrder("kotlin", ["gradle/actions/wrapper-validation", ffmpeg, "./gradlew --no-daemon build"]);
});

test("the web job checks the contract, types, lint and the built app, then runs the unit tests and the UI tests on desktop and phone", () => {
  assertInOrder("web", [
    "npm ci --no-audit",
    "npm run contract:check",
    "npm run typecheck",
    "npm run lint",
    "npm run build",
    "bash scripts/check-web-build.sh dist",
    "npm test",
    "npm run test:ui",
  ]);
  const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  assert.equal(scripts.test, `tsx --test "web/tests/**/*.test.ts"`);
  assert.equal(scripts["test:ui"], "playwright test --project=desktop --project=phone");
});

test("the e2e job runs the end-to-end tests, and the native job runs them on the native api, then starts the image", () => {
  assertInOrder("e2e", ["npm ci --no-audit", E2E_RUN]);
  assert.ok(!doings("e2e").some((doing) => doing.includes("ARCHIVE_E2E_NATIVE")));
  assertInOrder("native", ["npm ci --no-audit", NATIVE_RUN, "bash scripts/api-image.sh ci 8630"]);
});

test("no step may fail without failing its job, and only the failure steps have a condition", () => {
  assert.ok(!/continue-on-error/.test(ci));
  const failureSteps = JOBS.flatMap(steps).filter(isFailureStep);
  for (const step of failureSteps) {
    assert.equal(field(step, "if"), "failure()", step);
  }
  assert.equal(ci.match(/^ +(?:- )?if:/gm)?.length, failureSteps.length, "an if: elsewhere can skip a check");
});

test("every step that pipes runs under bash's pipefail", () => {
  // Without shell: bash a step runs as bash -e, and a pipe's status is its last command's (tee's).
  const piping = JOBS.flatMap(steps).filter((step) => /(?:^|[^|])\|(?!\|)/m.test(field(step, "run") ?? ""));
  assert.ok(piping.length > 0);
  for (const step of piping) {
    assert.equal(field(step, "shell"), "bash", step);
  }
});

test("Gradle checks its own download, and every dependency's signature and sha256", () => {
  const wrapper = read("gradle/wrapper/gradle-wrapper.properties").split("\n");
  assert.ok(wrapper.some((line) => /^distributionSha256Sum=[0-9a-f]{64}$/.test(line)));
  assert.ok(wrapper.some((line) => /^distributionUrl=https\\:\/\/services\.gradle\.org\/distributions\/gradle-[\d.]+-bin\.zip$/.test(line)));
  assert.ok(wrapper.includes("validateDistributionUrl=true"));
  const metadata = read("gradle/verification-metadata.xml");
  assert.match(metadata, /<verify-metadata>true<\/verify-metadata>/);
  assert.match(metadata, /<verify-signatures>true<\/verify-signatures>/);
});

test("a failed job keeps its reports for a week, the e2e jobs' from their Logs step", () => {
  const paths: Record<string, string> = {
    kotlin: "*/build/reports/tests/test/\n*/build/test-results/test/*.xml",
    web: "test-results/",
    e2e: `\${{ runner.temp }}/e2e-artifacts`,
    native: `\${{ runner.temp }}/e2e-artifacts`,
  };
  assert.deepEqual(steps("leaks").filter((step) => UPLOAD_STEP.test(step)), []);
  const names = new Set<string>();
  for (const [name, kept] of Object.entries(paths)) {
    const all = steps(name);
    const uploads = all.filter((step) => UPLOAD_STEP.test(step));
    assert.equal(uploads.length, 1, name);
    const upload = uploads[0] ?? "";
    assert.equal(field(upload, "if"), "failure()", name);
    assert.equal(field(upload, "path"), kept, name);
    const days = Number(field(upload, "retention-days"));
    assert.ok(days >= 1 && days <= 7, `${name}: ${days}`);
    names.add(upload.match(/^ {10}name: (.+)$/m)?.[1] ?? "");
    if (name === "e2e" || name === "native") {
      const logs = all.findIndex((step) => field(step, "name") === "Logs");
      assert.ok(logs >= 0 && logs < all.indexOf(upload), name);
    }
  }
  assert.equal(names.size, 4);
});

test("the e2e jobs' Logs step keeps the logs and the JUnit report, not the traces, and prints the logs' ends", () => {
  const [e2e = "", native] = ["e2e", "native"].map((name) => field(steps(name).find((step) => field(step, "name") === "Logs") ?? "", "run"));
  assert.equal(native, e2e, "both jobs keep the same");
  const temp = mkdtempSync(path.join(tmpdir(), "ci-logs-"));
  try {
    const logs = path.join(temp, "logs");
    mkdirSync(path.join(logs, "e2e-results", "a-test"), { recursive: true });
    writeFileSync(path.join(logs, "e2e.log"), "an e2e line\n");
    writeFileSync(path.join(logs, "gradle.log"), "a gradle line\n");
    writeFileSync(path.join(logs, "e2e-results", "junit.xml"), "<testsuites/>\n");
    writeFileSync(path.join(logs, "e2e-results", "a-test", "trace.zip"), "a trace\n");
    writeFileSync(path.join(temp, "ui.out"), `e2e=1\nlogs=${logs}\n`);
    // As GitHub runs a step without shell: bash -e.
    const printed = execFileSync("bash", ["-e", "-c", e2e], { env: { PATH: process.env.PATH, RUNNER_TEMP: temp }, encoding: "utf8" });
    assert.deepEqual(readdirSync(path.join(temp, "e2e-artifacts")).sort(), ["e2e.log", "gradle.log", "junit.xml"]);
    assert.match(printed, /an e2e line/);
    assert.match(printed, /a gradle line/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("when a step before the e2e tests failed, the Logs step says so and adds no failure of its own", () => {
  const logsStep = field(steps("e2e").find((step) => field(step, "name") === "Logs") ?? "", "run") ?? "";
  const temp = mkdtempSync(path.join(tmpdir(), "ci-logs-"));
  try {
    const printed = execFileSync("bash", ["-e", "-c", logsStep], { env: { PATH: process.env.PATH, RUNNER_TEMP: temp }, encoding: "utf8" });
    assert.equal(printed, "A step before the end-to-end tests failed, so there are no logs.\n");
    assert.deepEqual(readdirSync(temp), []);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

const PINNED = "<the committed listing/>\n";
const DRY_RUN = "--no-daemon --info -Pnative --write-verification-metadata sha256 --dry-run help";

// The native job's pins step as GitHub runs it (bash -e), with stand-ins for gradlew (its first `fails` tries
// fail; a try that passes writes `listing`), sleep and cmp, which record each call.
function runPins(fails: number, listing = PINNED) {
  const temp = mkdtempSync(path.join(tmpdir(), "ci-pins-"));
  try {
    const repo = path.join(temp, "repo");
    const bin = path.join(temp, "bin");
    const home = path.join(temp, "home");
    const runner = path.join(temp, "runner");
    for (const dir of [path.join(repo, "gradle"), bin, path.join(home, "caches"), path.join(home, "wrapper"), runner]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(path.join(repo, "gradle", "verification-metadata.xml"), PINNED);
    writeFileSync(path.join(home, "caches", "a-download"), "");
    writeFileSync(path.join(home, "wrapper", "gradle.zip"), "");
    const stub = (file: string, lines: string[]) => writeFileSync(file, ["#!/usr/bin/env bash", ...lines, ""].join("\n"), { mode: 0o755 });
    // Each try notes whether it found the caches, then fills them again as a real try does.
    stub(path.join(repo, "gradlew"), [
      `try=$(( $(cat "$PINS_TEST/tries" 2> /dev/null || echo 0) + 1 )); echo "$try" > "$PINS_TEST/tries"`,
      `echo "$*" >> "$PINS_TEST/args"`,
      `if [ -e "$GRADLE_USER_HOME/caches/a-download" ]; then echo "$try: caches" >> "$PINS_TEST/homes"; else echo "$try: empty" >> "$PINS_TEST/homes"; fi`,
      `mkdir -p "$GRADLE_USER_HOME/caches" && touch "$GRADLE_USER_HOME/caches/a-download"`,
      `echo "try $try's log"`,
      `if [ "$try" -le "$PINS_TEST_FAILS" ]; then echo "try $try failed" >&2; exit 1; fi`,
      `printf '%s' "$PINS_TEST_LISTING" > gradle/verification-metadata.dryrun.xml`,
    ]);
    stub(path.join(bin, "sleep"), [`echo "$1" >> "$PINS_TEST/sleeps"`]);
    // By full path: on some machines bash puts other folders ahead of bin in PATH.
    const cmp = (process.env.PATH ?? "").split(path.delimiter).map((dir) => path.join(dir, "cmp")).find((file) => existsSync(file));
    assert.ok(cmp, "cmp is on PATH");
    stub(path.join(bin, "cmp"), [`echo cmp >> "$PINS_TEST/cmps"`, `exec '${cmp}' "$@"`]);
    const pinsStep = field(steps("native").find((step) => field(step, "name") === "Every dependency is pinned by sha256") ?? "", "run") ?? "";
    const ran = spawnSync("bash", ["-e", "-c", pinsStep], {
      cwd: repo,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        RUNNER_TEMP: runner,
        GRADLE_USER_HOME: home,
        PINS_TEST: temp,
        PINS_TEST_FAILS: String(fails),
        PINS_TEST_LISTING: listing,
      },
      encoding: "utf8",
    });
    const lines = (file: string) => (existsSync(path.join(temp, file)) ? readFileSync(path.join(temp, file), "utf8").trimEnd().split("\n") : []);
    assert.deepEqual(new Set(lines("args")), new Set([DRY_RUN]), "every try is the dry run, with --info");
    return {
      status: ran.status,
      printed: ran.stdout,
      homes: lines("homes"),
      sleeps: lines("sleeps"),
      cmps: lines("cmps").length,
      wrapperKept: existsSync(path.join(home, "wrapper", "gradle.zip")),
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

test("the pins step's dry run passes on its first try: nothing printed, no wait, the caches kept", () => {
  assert.deepEqual(runPins(0), { status: 0, printed: "", homes: ["1: caches"], sleeps: [], cmps: 1, wrapperKept: true });
});

test("a failed pins try prints its log, waits, and starts again from emptied caches with the wrapper kept", () => {
  assert.deepEqual(runPins(1), {
    status: 0,
    printed: "try 1's log\ntry 1 failed\n",
    homes: ["1: caches", "2: empty"],
    sleeps: ["30"],
    cmps: 1,
    wrapperKept: true,
  });
  assert.deepEqual(runPins(2), {
    status: 0,
    printed: "try 1's log\ntry 1 failed\ntry 2's log\ntry 2 failed\n",
    homes: ["1: caches", "2: empty", "3: empty"],
    sleeps: ["30", "60"],
    cmps: 1,
    wrapperKept: true,
  });
});

test("the pins step fails after three failed tries, before cmp, and a listing that isn't the committed one fails cmp", () => {
  assert.deepEqual(runPins(3), {
    status: 1,
    printed: "try 1's log\ntry 1 failed\ntry 2's log\ntry 2 failed\ntry 3's log\ntry 3 failed\n",
    homes: ["1: caches", "2: empty", "3: empty"],
    sleeps: ["30", "60"],
    cmps: 0,
    wrapperKept: true,
  });
  const unpinned = runPins(1, "<a listing with one more artifact/>\n");
  assert.equal(unpinned.status, 1);
  assert.equal(unpinned.cmps, 1);
});

test("a newer push to a pull request cancels its older run, and main's runs each finish", () => {
  assert.ok(
    ci.includes(
      `\nconcurrency:\n  group: ci-\${{ github.workflow }}-\${{ github.event_name == 'pull_request' && github.ref || github.run_id }}\n  cancel-in-progress: true\n`,
    ),
  );
});

test("under CI Playwright also writes a JUnit report into test-results, which CI keeps, and e2e's log holds the store's and the api's output", async () => {
  process.env.CI = "1";
  process.env.ARCHIVE_E2E = "1";
  const { default: config } = await import(pathToFileURL(path.join(REPO, "playwright.config.ts")).href);
  assert.deepEqual(config.reporter, [["list"], ["junit", { outputFile: "test-results/junit.xml" }]]);
  // The store and the api, then the web.
  assert.deepEqual(
    config.webServer.map((server: { stdout?: string }) => server.stdout),
    ["pipe", "pipe", undefined],
  );
});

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
