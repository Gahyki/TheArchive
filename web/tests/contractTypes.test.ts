import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

// npm run contract:check (scripts/contract-types.sh --check) keeps web/src/contract/*.gen.ts equal
// to the specs. It runs here on a copy of the files it reads, each copy with its own TMPDIR, so a
// spec can change without touching the checkout.

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const GENERATOR = path.join(REPO, "tools/contract-gen/node_modules");
const GENERATED = ["api", "store"].map((spec) => `web/src/contract/${spec}.gen.ts`);
const FILES = [
  "scripts/contract-types.sh",
  "tools/contract-gen/package.json",
  ...readdirSync(path.join(REPO, "openapi"))
    .filter((name) => name.endsWith(".yaml"))
    .map((name) => `openapi/${name}`),
  ...GENERATED,
];
const DESCRIPTION = "A description the types don't have yet.";

// CI's web job runs contract:check, which installs the generator, before the unit tests.
const installed = existsSync(path.join(GENERATOR, ".bin/openapi-typescript"));
assert.ok(installed || process.env.GITHUB_ACTIONS !== "true", "tools/contract-gen has no node_modules");
const skip = installed ? false : "tools/contract-gen has no node_modules: npm run contract:check installs it";

const trees: string[] = [];

after(() => {
  for (const tree of trees) {
    rmSync(tree, { recursive: true, force: true });
  }
});

/** A copy of what the script reads, the generator linked in, and an empty temp dir for it. */
function copyTree(): string {
  const tree = mkdtempSync(path.join(tmpdir(), "archive-contract-types-"));
  trees.push(tree);
  for (const file of FILES) {
    mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
    cpSync(path.join(REPO, file), path.join(tree, file));
  }
  symlinkSync(GENERATOR, path.join(tree, "tools/contract-gen/node_modules"));
  mkdirSync(path.join(tree, "tmp"));
  return tree;
}

function contractTypes(tree: string, ...args: string[]): { status: number | null; stderr: string } {
  const result = spawnSync("bash", [path.join(tree, "scripts/contract-types.sh"), ...args], {
    cwd: tree,
    env: { ...process.env, TMPDIR: path.join(tree, "tmp") },
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr };
}

/** Gives the spec's health operation a description, which its generated types then lack. */
function describeHealth(tree: string, spec: "api" | "store"): void {
  const file = path.join(tree, `openapi/${spec}.yaml`);
  const text = readFileSync(file, "utf8");
  const changed = text.replace("      operationId: health\n", `      operationId: health\n      description: ${DESCRIPTION}\n`);
  assert.notEqual(changed, text, `${spec}.yaml has a health operation`);
  writeFileSync(file, changed);
}

function assertGeneratedAsCommitted(tree: string, message: string): void {
  for (const file of GENERATED) {
    assert.ok(readFileSync(path.join(tree, file)).equals(readFileSync(path.join(REPO, file))), `${message}: ${file}`);
  }
}

test("--check passes on types that match the specs, and changes nothing", { skip }, () => {
  const tree = copyTree();
  assert.deepEqual(contractTypes(tree, "--check"), { status: 0, stderr: "" });
  assertGeneratedAsCommitted(tree, "after --check");
  assert.deepEqual(readdirSync(path.join(tree, "tmp")), []);
});

test("--check fails on a spec changed without regenerating, naming only that spec's types", { skip }, () => {
  for (const spec of ["api", "store"] as const) {
    const tree = copyTree();
    describeHealth(tree, spec);
    assert.deepEqual(contractTypes(tree, "--check"), {
      status: 1,
      stderr: `web/src/contract/${spec}.gen.ts is out of date: run npm run contract\n`,
    });
    assertGeneratedAsCommitted(tree, `after --check with ${spec}.yaml changed`);
    assert.deepEqual(readdirSync(path.join(tree, "tmp")), [], spec);
  }
});

test("without --check the types are made again from the specs, and --check passes after", { skip }, () => {
  const tree = copyTree();
  describeHealth(tree, "api");
  assert.deepEqual(contractTypes(tree), { status: 0, stderr: "" });
  const [api = "", store = ""] = GENERATED;
  assert.ok(readFileSync(path.join(tree, api), "utf8").includes(DESCRIPTION), api);
  assert.ok(readFileSync(path.join(tree, store)).equals(readFileSync(path.join(REPO, store))), store);
  assert.deepEqual(contractTypes(tree, "--check"), { status: 0, stderr: "" });
});
