import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { webSecurityHeaders } from "../csp.js";
import { deployedStoreUrl, deployedWebHeaders } from "../deployedStore.js";

// The deployed ARCHIVE_STORE_URL by the rule the api keeps too (openapi/cases/store-url.json).

const REFUSED =
  "ARCHIVE_STORE_URL must be the store's https origin with a public host name, like https://store.example.com: no IP address, localhost, path, query or user.";

type StoreUrlCase = { value: string; origin?: string; refused?: boolean };

const cases = (
  JSON.parse(readFileSync(new URL("../../openapi/cases/store-url.json", import.meta.url), "utf8")) as { publicHttps: StoreUrlCase[] }
).publicHttps;

test("the deployed store URL follows the shared cases: the store's https origin with a public host name, or a fixed refusal", () => {
  assert.ok(cases.length > 0);
  for (const { value, origin, refused } of cases) {
    if (refused) {
      assert.throws(
        () => deployedStoreUrl(value),
        (error: unknown) => error instanceof Error && error.message === REFUSED && error.cause === undefined && Object.keys(error).length === 0,
        value,
      );
    } else {
      assert.equal(new URL(deployedStoreUrl(value) ?? "").origin, origin, value);
    }
  }
});

test("unset or blank, there is no store, and the headers are webSecurityHeaders(null)", () => {
  for (const blank of [undefined, "", "  "]) {
    assert.equal(deployedStoreUrl(blank), null);
    assert.deepEqual(deployedWebHeaders(blank), Object.entries(webSecurityHeaders(null)).map(([key, value]) => ({ key, value })));
  }
});

test("a store's headers are webSecurityHeaders of its origin, as Vercel's header list", () => {
  for (const { value, origin } of cases.filter((entry) => !entry.refused)) {
    assert.deepEqual(deployedWebHeaders(value), Object.entries(webSecurityHeaders(origin ?? "")).map(([key, value]) => ({ key, value })), value);
  }
});
