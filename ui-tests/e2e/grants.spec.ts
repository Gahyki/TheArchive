import { randomBytes, randomUUID } from "node:crypto";
import type { APIResponse } from "@playwright/test";
import { storeUrl, webUrl } from "../ports.ts";
import { apiKey, otherKey, VIEW_TTL_SECONDS, viewGrant } from "./grants.ts";
import {
  checked,
  expect,
  expectInCi,
  fileList,
  fixture,
  leakNeedles,
  needs,
  newFolder,
  test,
  uniqueName,
  upload,
  viewOfOnlyFile,
} from "./support.ts";

// The store checks every grant itself: one signed with another key, or one past its time, gets the
// same generic 401 as any refusal, and no answer, right or wrong, says where the store keeps files.

async function refused(answer: Promise<APIResponse>, message: string, what: string) {
  const got = await checked(answer, what);
  expect(got.status(), what).toBe(401);
  expect(await got.json(), what).toEqual({ error: { code: "grant_refused", message } });
}

test("grants the api never gave are refused: another key, or past their time", async ({ watched: page, request }) => {
  const key = apiKey();
  needs(key !== null, "the api's grant key (scripts/ui.sh exports ARCHIVE_GRANT_PRIVATE_KEY)");
  const folderId = await newFolder(page, uniqueName("Grants"));
  await upload(page, [await fixture("one-page.pdf", "application/pdf", "statement.pdf")]);
  const view = await viewOfOnlyFile(page.request, folderId);
  const original = (grant: string) => `${storeUrl}/blobs/${view.blobId}/original?grant=${encodeURIComponent(grant)}`;
  const claims = { assetId: view.assetId, blobId: view.blobId, filename: "statement.pdf" };

  const good = await checked(request.get(original(view.grant)), "a good grant");
  expect(good.status()).toBe(200);
  const ours = await checked(request.get(original(viewGrant(key ?? otherKey(), claims))), "a grant made here");
  expect(ours.status(), "a grant made here with the api's key is a real one").toBe(200);

  await refused(request.get(original(viewGrant(otherKey(), claims))), "This grant is not valid.", "another key");
  const longAgo = Math.floor(Date.now() / 1000) - VIEW_TTL_SECONDS - 3600;
  await refused(
    request.get(original(viewGrant(key ?? otherKey(), claims, longAgo))),
    "This grant has expired. Ask the app for a new one.",
    "expired",
  );
  const [header, payload] = view.grant.split(".");
  const swapped = JSON.parse(Buffer.from(payload ?? "", "base64url").toString());
  swapped.blobId = randomBytes(16).toString("hex");
  const tampered = `${header}.${Buffer.from(JSON.stringify(swapped)).toString("base64url")}.${view.grant.split(".")[2]}`;
  await refused(request.get(original(tampered)), "This grant is not valid.", "a changed payload");
  await refused(
    request.get(`${storeUrl}/blobs/${view.blobId}`, { headers: { authorization: `Bearer ${viewGrant(otherKey(), claims)}` } }),
    "This grant is not valid.",
    "blob info with another key",
  );

  // The page itself keeps working with the api's own grants.
  await expect(fileList(page).getByRole("button", { name: /statement\.pdf/ })).toBeVisible();
});

test("the store's error answers never name its data dir", async ({ request }) => {
  const key = apiKey();
  expectInCi(key !== null, "the api's grant key");
  const missing = randomBytes(16).toString("hex");
  const grant = key ? viewGrant(key, { assetId: randomUUID(), blobId: missing, filename: "x.pdf" }) : "x.y.z";
  const attempts: [string, string, Record<string, string>][] = [
    ["GET", `/blobs/${missing}`, { authorization: `Bearer ${grant}` }],
    ["GET", `/blobs/${missing}/original?grant=${encodeURIComponent(grant)}`, {}],
    ["GET", `/blobs/${missing}/display?grant=${encodeURIComponent(grant)}`, { range: "bytes=99999999-" }],
    ["GET", `/blobs/${missing}/original?grant=not-a-grant`, {}],
    ["GET", "/blobs/..%2F..%2Fetc/original", {}],
    ["GET", `/uploads/${randomUUID()}`, {}],
    ["PATCH", `/uploads/${randomUUID()}`, { authorization: "Bearer x.y.z", "content-type": "application/offset+octet-stream" }],
    ["POST", `/uploads/${randomUUID()}/complete`, {}],
    ["DELETE", `/blobs/${missing}`, { authorization: `Bearer ${grant}` }],
    ["GET", "/nothing-here", { origin: webUrl }],
  ];
  for (const [method, path, headers] of attempts) {
    const answer = await checked(request.fetch(`${storeUrl}${path}`, { method, headers }), `${method} ${path}`);
    expect(answer.status(), `${method} ${path}`).toBeGreaterThanOrEqual(400);
    expect(answer.headers().server, `${method} ${path} names the server`).toBeUndefined();
  }
  const health = await checked(request.get(`${storeUrl}/health`), "the store's health");
  expect(await health.text()).toBe('{"status":"ok"}');
});

test("an answer a spec asked for itself fails the leak check when its headers or body name the store's data dir", async () => {
  const [dir = ""] = leakNeedles();
  expect(dir, "ARCHIVE_STORE_DATA_DIR must name the e2e store's data dir").not.toBe("");
  const answer = (headers: Record<string, string>, body: string) => ({
    status: () => 404,
    headers: () => headers,
    body: async () => Buffer.from(body),
  });
  const clean = answer({ "content-type": "application/json" }, '{"error":{"code":"not_found","message":"Not found."}}');
  expect(await checked(clean, "a clean answer")).toBe(clean);
  await expect(checked(answer({}, `{"error":{"message":"${dir} is full"}}`), "a body")).rejects.toThrow("a body names the store's data dir");
  await expect(checked(answer({ "x-where": dir }, "{}"), "a header")).rejects.toThrow("a header names the store's data dir");
});
