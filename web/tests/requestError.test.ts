import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeError,
  errorFromBody,
  isAbortError,
  isRetryable,
  RequestError,
  type RequestErrorCode,
} from "../src/lib/requestError.js";

test("an ApiError body gives the code and message", () => {
  const error = errorFromBody("api", 409, JSON.stringify({ error: { code: "conflict", message: "Taken." } }));
  assert.equal(error.code, "conflict");
  assert.equal(error.message, "Taken.");
  assert.equal(describeError(error), "Taken.");
});

test("answers without a body get a code from their status", () => {
  assert.equal(errorFromBody("store", 401, "").code, "grant_refused");
  assert.equal(errorFromBody("api", 401, "").code, "unauthenticated");
  assert.equal(errorFromBody("store", 502, "<html>").code, "store_unavailable");
  assert.equal(errorFromBody("store", 507, "").code, "quota_exceeded");
  assert.equal(errorFromBody("api", 418, "nope").code, "invalid_request");
  assert.equal(errorFromBody("store", 409, "", 12).offset, 12);
  assert.equal(errorFromBody("store", 413, "<html>").code, "invalid_request", "a proxy's 413 says nothing about the file");
});

test("every bodyless status gives its code on each side", () => {
  const codes: [status: number, store: RequestErrorCode, api: RequestErrorCode][] = [
    [401, "grant_refused", "unauthenticated"],
    [403, "forbidden", "forbidden"],
    [404, "not_found", "not_found"],
    [409, "conflict", "conflict"],
    [413, "invalid_request", "invalid_request"],
    [415, "unsupported_type", "unsupported_type"],
    [418, "invalid_request", "invalid_request"],
    [500, "internal", "internal"],
    [502, "store_unavailable", "internal"],
    [503, "store_unavailable", "internal"],
    [504, "store_unavailable", "internal"],
    [507, "quota_exceeded", "quota_exceeded"],
  ];
  // A proxy's own JSON, and an ApiError's shape with a code no server has, are no ApiError either.
  const bodies = ["", JSON.stringify({ message: "Bad gateway" }), JSON.stringify({ error: { code: "teapot", message: "Short." } })];
  for (const [status, store, api] of codes) {
    for (const body of bodies) {
      for (const [source, code] of [["store", store], ["api", api]] as const) {
        const error = errorFromBody(source, status, body);
        assert.deepEqual([error.source, error.status, error.code], [source, status, code], `${source} ${status} ${body}`);
      }
    }
  }
});

test("answers without a body get a sentence for people, never the status alone", () => {
  for (const status of [400, 403, 404, 409, 413, 415, 418, 500, 502, 507]) {
    for (const source of ["api", "store"] as const) {
      const message = describeError(errorFromBody(source, status, ""));
      assert.doesNotMatch(message, /HTTP|\d{3}/, `${source} ${status}`);
    }
  }
  assert.equal(describeError(errorFromBody("store", 409, "")), "Your PC refused this upload. Upload it again.");
});

test("each code reads as its sentence, whatever the answer's own message", () => {
  const sentences: [RequestErrorCode, string][] = [
    ["unauthenticated", "You're signed out. Sign in again."],
    ["grant_refused", "Access to this file ran out. Try again."],
    ["database_unavailable", "Archive's database isn't answering. Try again in a moment."],
    ["bad_response", "Archive sent an answer this page doesn't understand. Reload and try again."],
    ["internal", "Something went wrong. Try again."],
    ["store_unavailable", "Your PC can't be reached right now. It may be off."],
  ];
  for (const [code, sentence] of sentences) {
    for (const source of ["api", "store"] as const) {
      assert.equal(describeError(new RequestError(source, 500, code, "The answer's own words.")), sentence, `${source} ${code}`);
    }
  }
  assert.equal(describeError(errorFromBody("api", 401, "")), "You're signed out. Sign in again.");
  assert.equal(describeError(errorFromBody("store", 401, "")), "Access to this file ran out. Try again.");
  assert.equal(describeError(errorFromBody("store", 504, "")), "Your PC can't be reached right now. It may be off.");
});

test("only no answer and server-side failures are worth retrying", () => {
  assert.equal(isRetryable(new RequestError("store", 0, "network", "x")), true);
  assert.equal(isRetryable(new RequestError("api", 503, "store_unavailable", "x")), true);
  assert.equal(isRetryable(new RequestError("api", 500, "internal", "x")), true);
  assert.equal(isRetryable(new RequestError("store", 507, "quota_exceeded", "x")), false);
  assert.equal(isRetryable(new RequestError("api", 501, "not_implemented", "x")), false);
  assert.equal(isRetryable(new RequestError("store", 413, "payload_too_large", "x")), false);
  assert.equal(isRetryable(new RequestError("store", 415, "unsupported_type", "x")), false);
  assert.equal(isRetryable(new Error("x")), false);
});

test("messages are for people", () => {
  assert.match(describeError(new RequestError("store", 0, "network", "x")), /PC can't be reached/);
  assert.match(describeError(new RequestError("api", 0, "network", "x")), /Can't reach Archive/);
  assert.match(describeError(new RequestError("api", 503, "store_unavailable", "x")), /PC can't be reached/);
  assert.equal(describeError(new DOMException("x", "AbortError")), "Stopped.");
  assert.equal(isAbortError(new DOMException("x", "AbortError")), true);
  assert.equal(describeError("odd"), "Something went wrong.");
});
