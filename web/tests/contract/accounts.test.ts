import assert from "node:assert/strict";
import { test } from "node:test";
import { accountName, MeResponse, ROLE_LABELS } from "../../src/contract/accounts.js";

const account = { sub: "test:premium", email: "premium@example.com", role: "premium", firstName: "Robin", lastName: "Example" } as const;

test("the name line is the first and last name, only when the account has both", () => {
  assert.equal(accountName(account), "Robin Example");
  assert.equal(accountName({ firstName: "Robin", lastName: null }), null);
  assert.equal(accountName({ firstName: null, lastName: "Example" }), null);
  assert.equal(accountName({ firstName: null, lastName: null }), null);
});

test("roles read as app.gahyki.com names them", () => {
  assert.deepEqual(ROLE_LABELS, { owner: "Owner", premium: "Premium", member: "Member" });
});

test("api me's account has a first and last name, each 1 to 100 characters or null", () => {
  assert.deepEqual(MeResponse.parse({ account }), { account });
  const unnamed = { ...account, firstName: null, lastName: null };
  assert.deepEqual(MeResponse.parse({ account: unnamed }), { account: unnamed });
  assert.equal(MeResponse.safeParse({ account: { ...account, firstName: "W".repeat(100) } }).success, true);
  for (const bad of [
    { ...account, firstName: "W".repeat(101) },
    { ...account, lastName: "" },
    { ...account, firstName: 7 },
    { sub: account.sub, email: account.email, role: account.role, firstName: null },
    { sub: account.sub, email: account.email, role: account.role, lastName: null },
    { sub: account.sub, email: account.email, role: account.role },
  ]) {
    assert.equal(MeResponse.safeParse({ account: bad }).success, false, JSON.stringify(bad));
  }
});
