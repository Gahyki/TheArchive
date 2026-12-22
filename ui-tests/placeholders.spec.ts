import { expect, test } from "./fixtures.ts";
import { owner } from "./mock/archive.ts";

test("loading states say what is loading", async ({ page, archive, isMobile }) => {
  archive.hold("GET", /^\/api\/status$/);
  archive.hold("GET", /^\/api\/folders$/);
  archive.hold("GET", /^\/api\/folders\/[^/]+\/assets$/);
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Checking your PC…");
  await expect(page.locator("[data-pc-state]")).toHaveAttribute("data-pc-state", "loading");
  const tree = page.getByRole("navigation", { name: "Folders" });
  if (isMobile) {
    await tree.getByRole("button", { name: "Show folders" }).click();
  }
  await expect(tree.getByText("Loading folders…")).toBeVisible();
  await expect(page.locator("#files").getByText("Loading files…")).toBeVisible();

  archive.hold("GET", /^\/api\/me$/);
  await page.goto("/");
  await expect(page.getByRole("main")).toHaveText("Loading…");
  await expect(page.locator("[data-pc-state]")).toHaveCount(0);
});

test("the header's Account button shows the account, and the empty details column says nothing opens until View", async ({
  page,
  archive,
  isMobile,
}) => {
  archive.asset("beach.jpg");
  await page.goto("/");
  await expect(page.getByRole("button", { name: /beach\.jpg/ })).toBeVisible();
  const email = page.getByRole("banner").getByText(owner.email);
  const empty = page.getByRole("complementary", { name: "Details" });
  await expect(email).toBeHidden();
  await page.getByRole("banner").getByRole("button", { name: "Account", exact: true }).click();
  await expect(email).toBeVisible();
  await page.keyboard.press("Escape");
  if (isMobile) {
    await expect(empty).toHaveCount(0);
  } else {
    await expect(empty).toHaveText("Select a file to see its details. Nothing opens until you press View.");
    await page.getByRole("button", { name: /beach\.jpg/ }).click();
    await expect(empty).toHaveCount(0);
    await page.getByRole("complementary", { name: "beach.jpg" }).getByRole("button", { name: "Close details" }).click();
    await expect(empty).toBeVisible();
  }
});
