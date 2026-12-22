import { storeUrl } from "../ports.ts";
import { checked, expect, test } from "./support.ts";

// Real Kotlin api and store, no mocks (the e2e project, signed in as its owner): the shell of the app.
test("the landing page loads under the strict CSP, and the PC status shows", async ({ watched: page }) => {
  const statusCalls: number[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/status") {
      statusCalls.push(response.status());
    }
  });

  const response = await page.goto("/");
  const csp = response?.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain(`img-src 'self' data: ${storeUrl};`);
  expect(csp).toContain(`media-src 'self' ${storeUrl};`);
  expect(csp).toContain(`connect-src 'self' ${storeUrl}`);
  expect(csp).not.toContain("blob:");
  expect(response?.headers()["x-content-type-options"]).toBe("nosniff");

  await expect(page.getByRole("heading", { level: 1, name: "Archive" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Folders" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(/^(Your PC is (on|off)|PC status not checked yet)$/);
  expect(statusCalls).toEqual([200]);
});

test("the Account button shows local sign-in's account from the real api: its email and role, and no name", async ({ watched: page }) => {
  await page.goto("/");
  const me = await checked(page.request.get("/api/me"), "api me");
  expect(await me.json()).toEqual({
    account: { sub: "dev:owner@example.com", email: "owner@example.com", role: "owner", firstName: null, lastName: null },
  });
  await page.getByRole("banner").getByRole("button", { name: "Account", exact: true }).click();
  const panel = page.getByRole("region", { name: "Account" });
  const who = panel.getByText("owner@example.com", { exact: true }).locator("..").locator(":scope > *");
  await expect(who).toHaveText(["owner@example.com", "Owner"]);
  await expect(panel.getByRole("button", { name: "Sign out" })).toHaveAccessibleDescription("owner@example.com");
});

test("the api answers through the app's /api proxy, and the store answers health", async ({ watched: page, request }) => {
  const api = await checked(page.request.get("/api/health"), "the api's health");
  expect(api.status()).toBe(200);
  expect(await api.json()).toEqual({ status: "ok" });

  const store = await checked(request.get(`${storeUrl}/health`), "the store's health");
  expect(store.status()).toBe(200);
  expect(store.headers()["content-security-policy"]).toContain("sandbox");
});
