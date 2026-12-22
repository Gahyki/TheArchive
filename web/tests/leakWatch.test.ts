import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The e2e leak watch (watchAnswers in ui-tests/e2e/support.ts) on a stand-in context, which hands it answers when a test says.

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const DATA_DIR = "/nowhere/leakmark0123";
process.env.ARCHIVE_STORE_DATA_DIR = DATA_DIR;
const { watchAnswers } = (await import(pathToFileURL(path.join(REPO, "ui-tests/e2e/support.ts")).href)) as {
  watchAnswers: (context: EventEmitter) => () => Promise<void>;
};

/** An answer whose headers come when the test calls give (or fail, with fail). headersRead says whether the watch asked for them. */
function answer(url: string, headers: Record<string, string> = {}) {
  let give = () => {};
  let fail = (_error: Error) => {};
  const got = new Promise<Record<string, string>>((resolve, reject) => {
    give = () => resolve(headers);
    fail = reject;
  });
  // Only the watch's read may see a failure; one it never asked for is no unhandled rejection.
  got.catch(() => {});
  const sent = {
    headersRead: false,
    url: () => url,
    allHeaders: () => {
      sent.headersRead = true;
      return got;
    },
    body: async () => Buffer.from("a body"),
    request: () => ({ method: () => "GET" }),
  };
  return { sent, give, fail };
}

const turn = () => new Promise((resolve) => setImmediate(resolve));
const named = (error: unknown) => error instanceof Error && error.message.includes("names the store's data dir");

test("a leak in an answer that comes while the watch waits fails the wait", async () => {
  const context = new EventEmitter();
  const watched = watchAnswers(context);
  const first = answer("http://127.0.0.1:4310/api/folders");
  context.emit("response", first.sent);
  const waited = watched();
  const late = answer("http://127.0.0.1:4310/api/status", { "x-where": DATA_DIR });
  context.emit("response", late.sent);
  first.give();
  await turn();
  late.give();
  await assert.rejects(waited, named);
});

test("the watch stops listening when its wait ends, passed or failed", async () => {
  const context = new EventEmitter();
  const clean = answer("http://127.0.0.1:4310/api/folders");
  const passing = watchAnswers(context);
  context.emit("response", clean.sent);
  clean.give();
  await passing();
  assert.equal(context.listenerCount("response"), 0);
  const leaking = answer("http://127.0.0.1:4310/api/folders", { "x-where": DATA_DIR });
  const failing = watchAnswers(context);
  context.emit("response", leaking.sent);
  leaking.give();
  await assert.rejects(failing(), named);
  assert.equal(context.listenerCount("response"), 0);
});

test("an answer after the wait isn't read", async () => {
  const context = new EventEmitter();
  await watchAnswers(context)();
  const after = answer("http://127.0.0.1:4310/api/status");
  context.emit("response", after.sent);
  after.give();
  await turn();
  assert.equal(after.sent.headersRead, false);
});

test("an answer that isn't http or https whose headers can't be read doesn't fail the wait", async () => {
  const context = new EventEmitter();
  const watched = watchAnswers(context);
  const viewer = answer("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html");
  context.emit("response", viewer.sent);
  viewer.fail(new Error("response.allHeaders: Target page, context or browser has been closed"));
  await watched();
  assert.equal(viewer.sent.headersRead, false);
});

test("an http answer whose headers can't be read still fails the wait", async () => {
  const context = new EventEmitter();
  const watched = watchAnswers(context);
  const closed = answer("http://127.0.0.1:4310/api/status");
  context.emit("response", closed.sent);
  const waited = watched();
  closed.fail(new Error("response.allHeaders: Target page, context or browser has been closed"));
  await assert.rejects(waited, /has been closed/);
});
