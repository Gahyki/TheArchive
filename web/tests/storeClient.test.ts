import assert from "node:assert/strict";
import { test } from "node:test";
import type { ViewGrantResponse } from "../src/contract/assets.js";
import { isRetryable, RequestError } from "../src/lib/requestError.js";
import { abortStoreUpload, fetchBlobInfo, fetchUploadOffset, readRenditionAt } from "../src/store/client.js";
import { BLOB_ID, blobInfo, type Call, fakeFetch, uuid } from "./fixtures.js";

const view: ViewGrantResponse = {
  assetId: uuid(),
  blobId: BLOB_ID,
  storeUrl: "https://store.example.com/base",
  grant: "view-grant",
  expiresAt: "2026-12-17T10:30:00.000Z",
};

const target = { storeUrl: "http://127.0.0.1:4312", uploadId: uuid(), grant: "upload-grant" };

/** Grants go as a bearer token; no cookies, no cache and no referrer go to the store. */
function assertGrantOnly(call: Call | undefined, grant: string) {
  const headers = call?.init.headers as Record<string, string> | undefined;
  assert.equal(headers?.Authorization, `Bearer ${grant}`);
  assert.equal(call?.init.credentials, "omit");
  assert.equal(call?.init.cache, "no-store");
  assert.equal(call?.init.referrerPolicy, "no-referrer");
}

test("blob info goes to the store with the grant as a bearer token and no cookies", async () => {
  const { fetcher, calls } = fakeFetch(() => new Response(JSON.stringify(blobInfo()), { status: 200 }));
  assert.deepEqual(await fetchBlobInfo(view, undefined, fetcher), blobInfo());
  assert.equal(calls[0]?.url, `https://store.example.com/base/blobs/${BLOB_ID}`);
  assertGrantOnly(calls[0], "view-grant");
});

test("blob info for another blob, or a refused grant, is an error", async () => {
  const other = (async () =>
    new Response(JSON.stringify(blobInfo({ blobId: "f".repeat(32) })), { status: 200 })) as typeof fetch;
  await assert.rejects(fetchBlobInfo(view, undefined, other), (error: unknown) => {
    return error instanceof RequestError && error.code === "bad_response";
  });
  const refused = (async () =>
    new Response(JSON.stringify({ error: { code: "grant_refused", message: "Expired." } }), { status: 401 })) as typeof fetch;
  await assert.rejects(fetchBlobInfo(view, undefined, refused), (error: unknown) => {
    return error instanceof RequestError && error.source === "store" && error.code === "grant_refused";
  });
  const off = (async () => {
    throw new TypeError("Failed to fetch");
  }) as typeof fetch;
  await assert.rejects(fetchBlobInfo(view, undefined, off), (error: unknown) => {
    return error instanceof RequestError && error.source === "store" && error.code === "network";
  });
});

test("reading a rendition asks for a few bytes from the offset, with the grant as a bearer token", async () => {
  const { fetcher, calls } = fakeFetch(() => new Response(new Uint8Array(1024), { status: 206 }));
  await readRenditionAt(view, "display", 4096, undefined, fetcher);
  assert.equal(calls[0]?.url, `https://store.example.com/base/blobs/${BLOB_ID}/display`);
  const headers = calls[0]?.init.headers as Record<string, string> | undefined;
  assert.equal(headers?.Range, "bytes=4096-5119");
  assertGrantOnly(calls[0], "view-grant");
});

test("bytes the store can't send are an error that says why", async () => {
  const tunnel = (async () => new Response("Bad gateway", { status: 502 })) as typeof fetch;
  await assert.rejects(readRenditionAt(view, "original", 0, undefined, tunnel), (error: unknown) => {
    return error instanceof RequestError && error.code === "store_unavailable";
  });
  const missing = (async () =>
    new Response(JSON.stringify({ error: { code: "not_found", message: "Not found." } }), { status: 404 })) as typeof fetch;
  await assert.rejects(readRenditionAt(view, "original", 0, undefined, missing), (error: unknown) => {
    return error instanceof RequestError && error.code === "not_found";
  });
  const broken = (async () =>
    new Response(new ReadableStream({ pull: (controller) => controller.error(new TypeError("network error")) }), {
      status: 206,
    })) as typeof fetch;
  await assert.rejects(readRenditionAt(view, "original", 0, undefined, broken), (error: unknown) => {
    return error instanceof RequestError && error.code === "network";
  });
});

test("blob info that isn't JSON is a bad answer", async () => {
  const page = (async () =>
    new Response("<!doctype html><title>Tunnel</title>", {
      status: 200,
      headers: { "Content-Type": "text/html" },
    })) as typeof fetch;
  await assert.rejects(fetchBlobInfo(view, undefined, page), (error: unknown) => {
    assert.ok(error instanceof RequestError);
    assert.equal(error.source, "store");
    assert.equal(error.status, 200);
    assert.equal(error.code, "bad_response");
    assert.equal(error.message, "Your PC's answer wasn't JSON.");
    return true;
  });
});

test("the upload offset comes from the Upload-Offset header of a HEAD; a missing or malformed one is a bad answer", async () => {
  const { fetcher, calls } = fakeFetch(
    () => new Response(null, { status: 200, headers: { "Upload-Offset": "4096", "Upload-Length": "9000" } }),
  );
  assert.equal(await fetchUploadOffset(target, new AbortController().signal, fetcher), 4096);
  assert.equal(calls[0]?.url, `http://127.0.0.1:4312/uploads/${target.uploadId}`);
  assert.equal(calls[0]?.init.method, "HEAD");
  assertGrantOnly(calls[0], "upload-grant");
  const offset = (value: string | null) =>
    (async () => new Response(null, { status: 200, headers: value === null ? {} : { "Upload-Offset": value } })) as typeof fetch;
  assert.equal(await fetchUploadOffset(target, new AbortController().signal, offset("0")), 0);
  for (const value of [null, "", "-1", "1.5", "1e3", "0x10", "9007199254740993"]) {
    await assert.rejects(fetchUploadOffset(target, new AbortController().signal, offset(value)), (error: unknown) => {
      assert.ok(error instanceof RequestError);
      assert.equal(error.code, "bad_response", String(value));
      assert.equal(error.message, "Your PC didn't say how much it has.");
      return true;
    });
  }
});

test("a HEAD the store refuses or can't answer gets the code its status says", async () => {
  for (const [status, code, retryable] of [
    [401, "grant_refused", false],
    [404, "not_found", false],
    [502, "store_unavailable", true],
    [503, "store_unavailable", true],
    [504, "store_unavailable", true],
  ] as const) {
    const bodyless = (async () => new Response(null, { status })) as typeof fetch;
    await assert.rejects(fetchUploadOffset(target, new AbortController().signal, bodyless), (error: unknown) => {
      assert.ok(error instanceof RequestError);
      assert.equal(error.source, "store");
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.equal(isRetryable(error), retryable, String(status));
      return true;
    });
  }
});

test("releasing an upload deletes it at the store with the upload's grant, and sends no cookies", async () => {
  const release = { storeUrl: "https://store.example.com/base", uploadId: uuid(), grant: "upload-grant" };
  const { fetcher, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  await abortStoreUpload(release, fetcher);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, `https://store.example.com/base/uploads/${release.uploadId}`);
  assert.equal(calls[0]?.init.method, "DELETE");
  assertGrantOnly(calls[0], "upload-grant");
  const off = (async () => {
    throw new TypeError("Failed to fetch");
  }) as typeof fetch;
  await assert.rejects(abortStoreUpload(release, off), (error: unknown) => {
    return error instanceof RequestError && error.source === "store" && error.code === "network";
  });
});
