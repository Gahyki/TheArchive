import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { ArchiveApi } from "../src/api/client.js";
import { RequestError } from "../src/lib/requestError.js";
import type { ViewGrantResponse } from "../src/contract/assets.js";
import {
  BLOB_INFO_TIMEOUT_MS,
  CHUNK_STALL_MS,
  fetchBlobInfo,
  fetchUploadOffset,
  OFFSET_TIMEOUT_MS,
  readRenditionAt,
  type StoreUploadTarget,
  sendUploadChunk,
} from "../src/store/client.js";
import { abortableSleep } from "../src/upload/engine.js";
import { COMPLETE_TIMEOUT_MS, createUploadTransport } from "../src/upload/transport.js";
import { asset, BLOB_ID, uuid } from "./fixtures.js";

const target: StoreUploadTarget = { storeUrl: "http://127.0.0.1:4312", uploadId: uuid(), grant: "upload-grant" };
const view: ViewGrantResponse = {
  assetId: uuid(),
  blobId: BLOB_ID,
  storeUrl: "http://127.0.0.1:4312",
  grant: "view-grant",
  expiresAt: "2026-12-17T10:30:00.000Z",
};

/** Just enough of XMLHttpRequest for one chunk: it keeps what was sent, and the test answers it, or doesn't. */
class FakeXhr {
  static current: FakeXhr | null = null;
  upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = "";
  aborted = false;
  withCredentials = false;
  opened: string[] = [];
  requestHeaders: Record<string, string> = {};
  body: unknown;
  private responseHeaders: Record<string, string> = {};

  open(method: string, url: string): void {
    this.opened = [method, url];
  }
  setRequestHeader(name: string, value: string): void {
    this.requestHeaders[name] = value;
  }
  getResponseHeader(name: string): string | null {
    return this.responseHeaders[name.toLowerCase()] ?? null;
  }
  send(body: unknown): void {
    this.body = body;
    FakeXhr.current = this;
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
  answer(status: number, headers: Record<string, string>): void {
    this.status = status;
    this.responseHeaders = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    this.onload?.();
  }
  /** No answer at all: the browser's network error. */
  fail(): void {
    this.onerror?.();
  }
}

function settled<T>(promise: Promise<T>) {
  const state: { done: boolean; value?: T; error?: unknown } = { done: false };
  promise.then(
    (value) => Object.assign(state, { done: true, value }),
    (error: unknown) => Object.assign(state, { done: true, error }),
  );
  return state;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function withFakeXhr(run: (t: TestContext) => Promise<void>): (t: TestContext) => Promise<void> {
  return async (t) => {
    const original = globalThis.XMLHttpRequest;
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
    try {
      await run(t);
    } finally {
      globalThis.XMLHttpRequest = original;
      FakeXhr.current = null;
    }
  };
}

test(
  "a chunk with no progress for the stall time is given up as no answer, not as a cancel",
  withFakeXhr(async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const result = settled(sendUploadChunk(target, 0, new Blob(["abcd"]), () => {}, new AbortController().signal));
    const xhr = FakeXhr.current;
    assert.ok(xhr);
    t.mock.timers.tick(CHUNK_STALL_MS - 1);
    xhr.upload.onprogress?.({ loaded: 2 });
    t.mock.timers.tick(CHUNK_STALL_MS - 1);
    await flush();
    assert.equal(result.done, false, "progress keeps the chunk going");
    t.mock.timers.tick(1);
    await flush();
    assert.equal(xhr.aborted, true);
    assert.ok(result.error instanceof RequestError);
    assert.equal(result.error.source, "store");
    assert.equal(result.error.code, "network");
    assert.equal(result.error.message, "Your PC stopped answering.");

    const silent = settled(sendUploadChunk(target, 0, new Blob(["abcd"]), () => {}, new AbortController().signal));
    t.mock.timers.tick(CHUNK_STALL_MS);
    await flush();
    assert.ok(silent.error instanceof RequestError, "no progress at all stalls too");
  }),
);

test(
  "a chunk the store took gives its new offset; cancelling is a cancel; a 409 carries the store's offset",
  withFakeXhr(async () => {
    const ok = settled(sendUploadChunk(target, 0, new Blob(["abcd"]), () => {}, new AbortController().signal));
    FakeXhr.current?.answer(204, { "Upload-Offset": "4" });
    await flush();
    assert.equal(ok.value, 4);

    const controller = new AbortController();
    const cancelled = settled(sendUploadChunk(target, 4, new Blob(["efgh"]), () => {}, controller.signal));
    controller.abort();
    await flush();
    assert.ok(cancelled.error instanceof DOMException);
    assert.equal(cancelled.error.name, "AbortError");

    const conflict = settled(sendUploadChunk(target, 4, new Blob(["efgh"]), () => {}, new AbortController().signal));
    FakeXhr.current?.answer(409, { "Upload-Offset": "2" });
    await flush();
    assert.ok(conflict.error instanceof RequestError);
    assert.equal(conflict.error.offset, 2);
  }),
);

test(
  "a chunk goes as one PATCH with its grant, offset and content type; no offset, or no answer, is an error",
  withFakeXhr(async () => {
    const chunk = new Blob(["efgh"]);
    const unsaid = settled(sendUploadChunk(target, 4, chunk, () => {}, new AbortController().signal));
    const xhr = FakeXhr.current;
    assert.ok(xhr);
    assert.deepEqual(xhr.opened, ["PATCH", `http://127.0.0.1:4312/uploads/${target.uploadId}`]);
    assert.deepEqual(xhr.requestHeaders, {
      Authorization: "Bearer upload-grant",
      "Upload-Offset": "4",
      "Content-Type": "application/offset+octet-stream",
    });
    assert.equal(xhr.body, chunk);
    assert.equal(xhr.withCredentials, false);
    xhr.answer(204, {});
    await flush();
    assert.ok(unsaid.error instanceof RequestError);
    assert.equal(unsaid.error.code, "bad_response");
    assert.equal(unsaid.error.message, "Your PC didn't say how much it has.");

    const lost = settled(sendUploadChunk(target, 4, chunk, () => {}, new AbortController().signal));
    FakeXhr.current?.fail();
    await flush();
    assert.ok(lost.error instanceof RequestError);
    assert.equal(lost.error.source, "store");
    assert.equal(lost.error.code, "network");

    FakeXhr.current = null;
    const controller = new AbortController();
    controller.abort();
    const cancelled = settled(sendUploadChunk(target, 4, chunk, () => {}, controller.signal));
    await flush();
    assert.ok(cancelled.error instanceof DOMException);
    assert.equal(cancelled.error.name, "AbortError");
    assert.equal(FakeXhr.current, null, "a cancelled chunk sends nothing");
  }),
);

/** A fetch that never answers; aborting it rejects the way browsers do, with a plain AbortError. */
const silentFetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted.", "AbortError")));
  })) as typeof fetch;

/** A fetch whose answer starts but whose bytes never come; aborting it errors the body, as browsers do. */
const stalledBodyFetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
  Promise.resolve(
    new Response(
      new ReadableStream({
        start: (stream) =>
          init?.signal?.addEventListener("abort", () => stream.error(new DOMException("Aborted.", "AbortError"))),
      }),
      { status: 206 },
    ),
  )) as typeof fetch;

test("a HEAD with no answer counts as no answer after its time limit; a cancel stays a cancel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = settled(fetchUploadOffset(target, new AbortController().signal, silentFetch));
  t.mock.timers.tick(OFFSET_TIMEOUT_MS - 1);
  await flush();
  assert.equal(result.done, false);
  t.mock.timers.tick(1);
  await flush();
  assert.ok(result.error instanceof RequestError);
  assert.equal(result.error.code, "network");

  const controller = new AbortController();
  const cancelled = settled(fetchUploadOffset(target, controller.signal, silentFetch));
  controller.abort();
  await flush();
  assert.ok(cancelled.error instanceof DOMException);
  assert.equal(cancelled.error.name, "AbortError");
});

test("blob info with no answer counts as no answer after its time limit; a cancel stays a cancel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = settled(fetchBlobInfo(view, undefined, silentFetch));
  t.mock.timers.tick(BLOB_INFO_TIMEOUT_MS - 1);
  await flush();
  assert.equal(result.done, false);
  t.mock.timers.tick(1);
  await flush();
  assert.ok(result.error instanceof RequestError);
  assert.equal(result.error.source, "store");
  assert.equal(result.error.code, "network");

  const controller = new AbortController();
  const cancelled = settled(fetchBlobInfo(view, controller.signal, silentFetch));
  controller.abort();
  await flush();
  assert.ok(cancelled.error instanceof DOMException);
  assert.equal(cancelled.error.name, "AbortError");
});

test("a rendition read with no answer counts as no answer after its time limit; a cancel stays a cancel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const fetcher of [silentFetch, stalledBodyFetch]) {
    const result = settled(readRenditionAt(view, "original", 0, undefined, fetcher));
    t.mock.timers.tick(BLOB_INFO_TIMEOUT_MS - 1);
    await flush();
    assert.equal(result.done, false);
    t.mock.timers.tick(1);
    await flush();
    assert.ok(result.error instanceof RequestError);
    assert.equal(result.error.source, "store");
    assert.equal(result.error.code, "network");
    assert.equal(result.error.message, "No answer from your PC.");

    const controller = new AbortController();
    const cancelled = settled(readRenditionAt(view, "original", 0, controller.signal, fetcher));
    await flush();
    controller.abort();
    await flush();
    assert.ok(cancelled.error instanceof DOMException);
    assert.equal(cancelled.error.name, "AbortError");
  }
});

test("a complete with no answer counts as no answer after its time limit, so it is asked again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const done = asset("photo.jpg");
  let answer = false;
  const api = {
    completeUpload: (_uploadId: string, signal?: AbortSignal) =>
      answer
        ? Promise.resolve(done)
        : new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new DOMException("Aborted.", "AbortError")));
          }),
  } as unknown as ArchiveApi;
  const transport = createUploadTransport(api);
  const silent = settled(transport.complete(target.uploadId, new AbortController().signal));
  t.mock.timers.tick(COMPLETE_TIMEOUT_MS);
  await flush();
  assert.ok(silent.error instanceof RequestError);
  assert.equal(silent.error.source, "api");
  assert.equal(silent.error.code, "network");

  const controller = new AbortController();
  const cancelled = settled(transport.complete(target.uploadId, controller.signal));
  controller.abort();
  await flush();
  assert.ok(cancelled.error instanceof DOMException);
  assert.equal(cancelled.error.name, "AbortError");

  answer = true;
  assert.equal(await transport.complete(target.uploadId, new AbortController().signal), done);
});

test("cancelling during a backoff wait stops it at once; otherwise it waits the whole time", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const waiting = settled(abortableSleep(60_000, controller.signal));
  controller.abort();
  await flush();
  assert.ok(waiting.error instanceof DOMException);
  assert.equal(waiting.error.name, "AbortError");

  const already = settled(abortableSleep(60_000, controller.signal));
  await flush();
  assert.ok(already.error instanceof DOMException);
  assert.equal(already.error.name, "AbortError");

  const full = settled(abortableSleep(60_000, new AbortController().signal));
  t.mock.timers.tick(59_999);
  await flush();
  assert.equal(full.done, false);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(full.done, true);
  assert.equal(full.error, undefined);
});
