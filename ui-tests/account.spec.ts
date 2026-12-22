import type { BrowserContext, Locator, Page } from "@playwright/test";
import type { Account } from "../web/src/contract/accounts.ts";
import { accountButton, accountPanel, whoIn } from "./accountPanel.ts";
import { expect, test } from "./fixtures.ts";
import { type MockArchive, owner, premium } from "./mock/archive.ts";

const SIGN_OUT = /^\/api\/auth\/sign-out$/;
const FAILED = "Something went wrong. Try again.";
/** app.gahyki.com's status line while its Sign out is out. */
const SIGNING_OUT = "Signing out…";
const SIGNED_OUT_NOTE = "You signed out of Archive. You may still be signed in at app.gahyki.com.";
/** What the page's live region says when a Sign out the panel doesn't show fails. */
const UNSEEN_FAILED = `Sign out didn't work. ${FAILED}`;
const BACK = "Back to app.gahyki.com";
const APP_GAHYKI_URL = "https://app.gahyki.com/";
const named: Account = { ...premium, firstName: "Robin", lastName: "Example" };

const signOutButton = (page: Page) => accountPanel(page).getByRole("button", { name: "Sign out" });
/** The page's one polite live region, outside the header. */
const liveRegion = (page: Page) => page.locator('[aria-live="polite"]');
const backLink = (page: Page) => accountPanel(page).getByRole("link", { name: BACK });
/** Answers app.gahyki.com's landing, in any of `context`'s tabs, with a page of that title. */
const stubAppGahyki = (context: BrowserContext) =>
  context.route(APP_GAHYKI_URL, (route) => route.fulfill({ contentType: "text/html", body: "<title>app.gahyki.com</title>" }));
/** `page` is on app.gahyki.com's landing, as `stubAppGahyki` answers it. */
async function expectAtAppGahyki(page: Page) {
  await expect(page).toHaveURL(APP_GAHYKI_URL);
  await expect(page).toHaveTitle("app.gahyki.com");
}

async function openPanel(page: Page, archive: MockArchive, account: Account = owner): Promise<Locator> {
  archive.account = account;
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Public" })).toBeVisible();
  await accountButton(page).click();
  await expect(accountPanel(page)).toBeVisible();
  return accountPanel(page);
}

test("the Account button opens the account panel on a click and closes it on the next; closed, the panel is out of sight and out of Tab's way", async ({
  page,
  archive,
}) => {
  archive.account = owner;
  await page.goto("/");
  const button = accountButton(page);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(accountPanel(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const panel = accountPanel(page);
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("id", (await button.getAttribute("aria-controls")) ?? "missing");
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
});

test("by keyboard: Skip to files, then the Account button; Enter and Space open and close the panel, Tab goes into it to Back to app.gahyki.com, then Sign out, and Tab out of it closes it", async ({
  page,
  archive,
  isMobile,
}) => {
  test.skip(isMobile, "keyboard");
  archive.account = owner;
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Public" })).toBeVisible();
  const button = accountButton(page);
  const panel = accountPanel(page);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to files" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(panel).toBeHidden();
  await page.keyboard.press("Space");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Space");
  await expect(panel).toBeHidden();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await expect(backLink(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(signOutButton(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(backLink(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(button).toBeFocused();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(panel).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate(() => document.activeElement?.closest("header") ?? null)).toBeNull();
  await expect(page.getByRole("navigation", { name: "Folders" }).locator(":focus")).toHaveCount(1);
});

test("Escape closes the panel and puts focus on its button, from the button, from inside the panel or after a click on its text; closed, it leaves Escape alone", async ({
  page,
  archive,
}) => {
  archive.asset("beach.jpg");
  const panel = await openPanel(page, archive);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(accountButton(page)).toBeFocused();
  await accountButton(page).click();
  await signOutButton(page).focus();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(accountButton(page)).toBeFocused();
  await accountButton(page).click();
  await panel.getByText(owner.email, { exact: true }).click();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(accountButton(page)).toBeFocused();
  await expect(page.getByRole("heading", { level: 2, name: "Public" })).toBeVisible();

  const row = page.getByRole("button", { name: /beach\.jpg/ });
  await row.focus();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await expect(panel).toBeHidden();
});

test("a click or tap outside the panel closes it and goes on to what it hit; one inside keeps it open", async ({ page, archive }) => {
  archive.asset("beach.jpg");
  const panel = await openPanel(page, archive);
  await panel.getByText(owner.email).click();
  await expect(panel).toBeVisible();
  await page.getByRole("heading", { level: 1, name: "Archive" }).click();
  await expect(panel).toBeHidden();
  await accountButton(page).click();
  await page.getByRole("button", { name: /beach\.jpg/ }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByRole("complementary", { name: "beach.jpg" })).toBeVisible();
});

for (const [who, account, lines] of [
  ["a premium account with both names: the name, the email, then the role", named, ["Robin Example", named.email, "Premium"]],
  ["the owner with no name: the email, then the role", owner, [owner.email, "Owner"]],
  ["an account with a first name alone: no name line", { ...premium, firstName: "Robin" }, [premium.email, "Premium"]],
  ["an account with a last name alone: no name line", { ...premium, lastName: "Example" }, [premium.email, "Premium"]],
] as const) {
  test(`the panel shows what app.gahyki.com's Account tab does, for ${who}, and Sign out reads the email`, async ({ page, archive }) => {
    const panel = await openPanel(page, archive, account);
    await expect(whoIn(panel, account.email)).toHaveText([...lines]);
    await expect(signOutButton(page)).toHaveAccessibleDescription(account.email);
    await expect(page.getByRole("banner").getByText(account.email)).toHaveCount(1);
  });
}

/** Where `part` is drawn; it must be. */
async function boxOf(part: Locator) {
  const box = await part.boundingBox();
  if (!box) {
    throw new Error(`${part} not drawn`);
  }
  return box;
}

test("while Sign out is out, the status line under it says Signing out… to screen readers too, and a sign-out that works takes the line away with the panel", async ({
  page,
  archive,
}) => {
  const panel = await openPanel(page, archive, named);
  const status = panel.getByRole("status");
  await expect(status).toHaveText("");
  const release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await expect(status).toHaveText(SIGNING_OUT);
  const [line, button, sheet] = [await boxOf(status), await boxOf(signOutButton(page)), await boxOf(panel)];
  expect(line.y, "under Sign out").toBeGreaterThanOrEqual(button.y + button.height);
  expect(line.y + line.height, "inside the panel").toBeLessThanOrEqual(sheet.y + sheet.height);
  release();
  await expect(page.getByText(SIGNING_OUT)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "You're not signed in" })).toBeFocused();
  await expect(liveRegion(page)).toHaveText(SIGNED_OUT_NOTE);
});

test("a failed Sign out's error takes the Signing out… line's place, and Sign out again puts the line back in the error's", async ({
  page,
  archive,
}) => {
  archive.fail("POST", SIGN_OUT, 500, "internal", "Down.", 2);
  const panel = await openPanel(page, archive, named);
  const status = panel.getByRole("status");
  const alert = panel.getByRole("alert");
  let release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await expect(status).toHaveText(SIGNING_OUT);
  const line = await boxOf(status);
  release();
  await expect(alert).toHaveText(FAILED);
  await expect(status).toHaveText("");
  const error = await boxOf(alert);
  expect(error, "where the line was").toEqual(line);

  release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await expect(status).toHaveText(SIGNING_OUT);
  await expect(alert).toHaveCount(0);
  const again = await boxOf(status);
  expect(again, "where the error was").toEqual(error);
  release();
  await expect(alert).toHaveText(FAILED);
  await expect(status).toHaveText("");
  expect(archive.count("api POST /api/auth/sign-out")).toBe(2);
});

test("Back to app.gahyki.com sits after the account lines and before Sign out, in the panel and on screen, and takes this tab to app.gahyki.com's landing", async ({
  page,
  context,
  archive,
  isMobile,
}) => {
  await stubAppGahyki(context);
  const panel = await openPanel(page, archive, named);
  await expect(panel.locator("p, a, button").filter({ hasText: /\S/ })).toHaveText(["Robin Example", named.email, "Premium", BACK, "Sign out"]);
  const link = backLink(page);
  await expect(link).toHaveText(BACK);
  await expect(link).toHaveAttribute("href", APP_GAHYKI_URL);
  await expect(link).not.toHaveAttribute("target");
  const [role, box, signOut] = [await boxOf(panel.getByText("Premium", { exact: true })), await boxOf(link), await boxOf(signOutButton(page))];
  expect(box.y, "drawn under the role").toBeGreaterThanOrEqual(role.y + role.height);
  expect(signOut.y, "drawn over Sign out").toBeGreaterThanOrEqual(box.y + box.height);
  expect(box.height, "its target's height").toBeGreaterThanOrEqual(isMobile ? 40 : 24);
  await (isMobile ? link.tap() : link.click());
  await expectAtAppGahyki(page);
  expect(context.pages()).toHaveLength(1);
});

/** What makes a control look like the panel's buttons: its outline and corners, its padding, its letters, its colors and its focus ring. */
const BUTTON_LOOK = [
  "border-width",
  "border-style",
  "border-color",
  "border-radius",
  "padding",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "letter-spacing",
  "text-transform",
  "text-decoration-line",
  "color",
  "background-color",
  "opacity",
  "box-shadow",
];

/** The lines the text of `part` is drawn on, each by its left and right edges. */
const textLinesOf = (part: Locator) =>
  part.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].map(({ left, right }) => ({ left, right }));
  });

/** How `part` looks once its transitions are over. */
const lookOf = (part: Locator) =>
  part.evaluate(async (node, names) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
    const style = getComputedStyle(node);
    return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
  }, BUTTON_LOOK);

/** How much wider `part` is than the one line of its text. */
async function roomAround(part: Locator): Promise<number> {
  const [line] = await textLinesOf(part);
  if (!line) {
    throw new Error(`${part} has no text`);
  }
  return (await boxOf(part)).width - (line.right - line.left);
}

test("Back to app.gahyki.com looks like Sign out: the same rounded outline, letters and colors, on hover and with the keyboard's focus too, on one line, as tall, at the same left edge, on a desktop with as much room around its label, and on a phone as wide", async ({
  page,
  archive,
  isMobile,
}) => {
  await openPanel(page, archive, named);
  const [link, signOut] = [backLink(page), signOutButton(page)];
  const look = await lookOf(signOut);
  expect(look["border-style"], "Sign out's outline").toBe("solid");
  expect(Number.parseFloat(look["border-radius"] ?? ""), "Sign out's corners").toBeGreaterThan(0);
  expect(await lookOf(link)).toEqual(look);
  expect(await textLinesOf(link), "on one line, as Sign out").toHaveLength(1);
  const [linkBox, signOutBox] = [await boxOf(link), await boxOf(signOut)];
  expect(linkBox.height).toBe(signOutBox.height);
  expect(linkBox.x).toBe(signOutBox.x);
  if (isMobile) {
    expect(linkBox.width).toBe(signOutBox.width);
  } else {
    expect(Math.abs((await roomAround(link)) - (await roomAround(signOut))), "as much room around its label").toBeLessThanOrEqual(1);
  }

  await signOut.hover();
  const hovered = await lookOf(signOut);
  if (!isMobile) {
    expect(hovered, "Sign out on hover").not.toEqual(look);
  }
  await link.hover();
  expect(await lookOf(link), "on hover").toEqual(hovered);
  await page.mouse.move(0, 0);
  await page.keyboard.press("Tab");
  await expect(link).toBeFocused();
  const focused = await lookOf(link);
  expect(focused["box-shadow"], "a focus ring").not.toBe(look["box-shadow"]);
  await page.keyboard.press("Tab");
  await expect(signOut).toBeFocused();
  expect(focused, "with the keyboard's focus").toEqual(await lookOf(signOut));
});

test("Back to app.gahyki.com is in the open account panel only: not on the signed-out, refused or didn't-load pages, not with the panel closed, and gone after Sign out", async ({
  page,
  archive,
}) => {
  // By its label or by where it goes.
  const anywhere = page.getByText(BACK).or(page.locator('a[href^="https://app.gahyki.com"]'));
  archive.account = "signed-out";
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect(anywhere).toHaveCount(0);

  archive.account = "member";
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Archive is for premium accounts" })).toBeVisible();
  await expect(anywhere).toHaveCount(0);

  archive.account = owner;
  archive.fail("GET", /^\/api\/me$/, 500, "internal", "Down.");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Archive didn't load" })).toBeVisible();
  await expect(anywhere).toHaveCount(0);

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 2, name: "Public" })).toBeVisible();
  await expect(anywhere).toHaveCount(1);
  await expect(anywhere).toBeHidden();
  await accountButton(page).click();
  await expect(page.getByRole("link", { name: BACK })).toHaveCount(1);
  await expect(backLink(page)).toBeVisible();
  await signOutButton(page).click();
  await expect(page.getByRole("heading", { name: "You're not signed in" })).toBeFocused();
  await expect(anywhere).toHaveCount(0);
});

test("while Sign out is out, Back to app.gahyki.com does nothing, dimmed as it is: leaving then would cut the sign-out off before its answer clears the session", async ({
  page,
  context,
  archive,
  isMobile,
}) => {
  await stubAppGahyki(context);
  const panel = await openPanel(page, archive, named);
  const here = page.url();
  const link = backLink(page);
  await expect(link).toHaveAttribute("aria-disabled", "false");
  const release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await expect(panel.getByRole("status")).toHaveText(SIGNING_OUT);
  await expect(link).toHaveAttribute("aria-disabled", "true");
  await expect(link).toHaveCSS("opacity", "0.4");
  // Past Playwright's wait for an enabled control, as a person's click is.
  await (isMobile ? link.tap({ force: true }) : link.click({ force: true }));
  await expect(link, "still here").toBeFocused();
  await page.keyboard.press("Enter");
  release();
  await expect(page.getByRole("heading", { name: "You're not signed in" })).toBeFocused();
  expect(page.url()).toBe(here);
  expect(archive.count("api POST /api/auth/sign-out")).toBe(1);
});

test("after a failed Sign out, Back to app.gahyki.com works again: no longer dimmed, it takes this tab to app.gahyki.com", async ({
  page,
  context,
  archive,
  isMobile,
}) => {
  await stubAppGahyki(context);
  archive.fail("POST", SIGN_OUT, 500, "internal", "Down.");
  const panel = await openPanel(page, archive, named);
  const link = backLink(page);
  const release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await expect(link).toHaveAttribute("aria-disabled", "true");
  release();
  await expect(panel.getByRole("alert")).toHaveText(FAILED);
  await expect(link).toHaveAttribute("aria-disabled", "false");
  await expect(link).toHaveCSS("opacity", "1");
  await (isMobile ? link.tap() : link.click());
  await expectAtAppGahyki(page);
});

test("a failed Sign out says why in the open panel, which Sign out then reads too; one at a time; and Sign out again works", async ({
  page,
  archive,
}) => {
  archive.fail("POST", SIGN_OUT, 500, "internal", "Down.");
  const panel = await openPanel(page, archive, named);
  const release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await expect(signOutButton(page)).toHaveAttribute("aria-disabled", "true");
  // Past Playwright's wait for an enabled control, as a person's second click is.
  await signOutButton(page).click({ force: true });
  release();
  await expect(panel.getByRole("alert")).toHaveText(FAILED);
  expect(archive.count("api POST /api/auth/sign-out")).toBe(1);
  await expect(panel).toBeVisible();
  await expect(signOutButton(page)).toBeFocused();
  await expect(signOutButton(page)).toHaveAttribute("aria-disabled", "false");
  await expect(signOutButton(page)).toHaveAccessibleDescription(`${named.email} ${FAILED}`);
  await expect(page.getByRole("heading", { level: 2, name: "Public" })).toBeVisible();

  await signOutButton(page).click();
  await expect(page.getByRole("heading", { name: "You're not signed in" })).toBeFocused();
  expect(archive.count("api POST /api/auth/sign-out")).toBe(2);
});

test("a Sign out that fails after Escape opens the panel again to show it; one that fails with focus elsewhere is only announced, saying it was Sign out, until the panel opens", async ({
  page,
  archive,
}) => {
  archive.asset("beach.jpg");
  archive.fail("POST", SIGN_OUT, 500, "internal", "Down.", 2);
  const panel = await openPanel(page, archive);

  let release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  release();
  await expect(panel.getByRole("alert")).toHaveText(FAILED);
  await expect(accountButton(page)).toBeFocused();
  await expect(liveRegion(page)).toHaveText("");

  release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await page.getByRole("button", { name: /beach\.jpg/ }).focus();
  await expect(panel).toBeHidden();
  release();
  await expect(liveRegion(page)).toHaveText(UNSEEN_FAILED);
  await expect(panel).toBeHidden();
  await expect(page.getByRole("button", { name: /beach\.jpg/ })).toBeFocused();
  await accountButton(page).click();
  await expect(panel.getByRole("alert")).toHaveText(FAILED);
  await expect(page.getByRole("alert")).toHaveCount(1);
  expect(archive.count("api POST /api/auth/sign-out")).toBe(2);
});

for (const [focus, where] of [
  ["in the details", async (_details: Locator) => {}],
  ["nowhere, after a tap on their text", async (details: Locator) => details.getByText("Type", { exact: true }).click()],
] as const) {
  test(`on a phone, a Sign out that fails while a file's details cover the page, with focus ${focus}, is heard from the page's live region, and the panel stays closed behind them`, async ({
    page,
    archive,
    isMobile,
  }) => {
    test.skip(!isMobile, "phones: the details cover the page");
    archive.asset("beach.jpg");
    archive.fail("POST", SIGN_OUT, 500, "internal", "Down.");
    await openPanel(page, archive);
    const release = archive.gate("POST", SIGN_OUT);
    await signOutButton(page).click();
    await page.getByRole("button", { name: /beach\.jpg/ }).click();
    const details = page.getByRole("complementary", { name: "beach.jpg" });
    await expect(details).toBeVisible();
    await where(details);
    // By CSS, which finds what an inert header hides from the page's roles too.
    const header = page.locator("header");
    await expect(header).toHaveAttribute("inert", "");
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(focus !== "in the details");
    release();
    await expect(liveRegion(page)).toHaveText(UNSEEN_FAILED);
    expect(await liveRegion(page).evaluate((node) => node.closest("[inert]"))).toBeNull();
    await expect(header.locator('section[aria-label="Account"]')).toBeHidden();
    await expect(header.locator('button[aria-label="Account"]')).toHaveAttribute("aria-expanded", "false");
    await expect(details).toBeVisible();
  });
}

test("a Sign out that fails after a click on the page, with focus nowhere, opens the panel again to show it", async ({ page, archive }) => {
  archive.fail("POST", SIGN_OUT, 500, "internal", "Down.");
  const panel = await openPanel(page, archive);
  const release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await page.getByRole("heading", { level: 1, name: "Archive" }).click();
  await expect(panel).toBeHidden();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  release();
  await expect(panel.getByRole("alert")).toHaveText(FAILED);
});

/** The longest email the panel is tested with, which wraps. */
const LONG_EMAIL = "first.middle.lastname.premium@subdomain.example.com";
/** The longest names the api passes on, in wide letters with nowhere to break but the space between them. */
const LONGEST: Account = { ...premium, email: LONG_EMAIL, firstName: "W".repeat(100), lastName: "M".repeat(100) };

/** Where the text of `part` is drawn across, which can run out of its box. */
const textSpanOf = (part: Locator) =>
  part.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const { left, right } = range.getBoundingClientRect();
    return { left, right };
  });

// 280: narrower than 18rem and its margins, as on a desktop zoomed to 500%.
for (const width of [280, 320, 412]) {
  test(`phones ${width} px wide: the Account button on the title's line and the status under it; the panel fits the screen with the longest names, a long email, Signing out… and a failed Sign out, each line of Back to app.gahyki.com inside its padding and centered, and nothing scrolls sideways`, async ({
    page,
    archive,
    isMobile,
  }) => {
    test.skip(!isMobile, "phones only");
    await page.setViewportSize({ width, height: 640 });
    archive.fail("POST", SIGN_OUT, 500, "internal", "Down.");
    const panel = await openPanel(page, archive, LONGEST);
    const release = archive.gate("POST", SIGN_OUT);
    await signOutButton(page).click();
    await expect(panel.getByRole("status")).toHaveText(SIGNING_OUT);
    const pending = await textSpanOf(panel.getByRole("status"));
    release();
    await expect(panel.getByRole("alert")).toHaveText(FAILED);

    const title = await boxOf(page.getByRole("heading", { level: 1, name: "Archive" }));
    const button = await boxOf(accountButton(page));
    const chip = await boxOf(page.locator("[data-pc-state]"));
    expect(Math.abs(title.y + title.height / 2 - (button.y + button.height / 2))).toBeLessThan(4);
    expect(button.width).toBe(44);
    expect((await boxOf(accountButton(page).locator("svg"))).width).toBe(22);
    expect(button.x + button.width).toBeLessThanOrEqual(width - 16);
    expect(chip.y).toBeGreaterThanOrEqual(button.y + button.height);

    const box = await boxOf(panel);
    expect(box.width).toBe(Math.min(288, width - 32));
    expect(box.x).toBeGreaterThanOrEqual(16);
    expect(box.x + box.width).toBeLessThanOrEqual(width - 16);
    expect(pending.left, "Signing out… inside the panel").toBeGreaterThanOrEqual(box.x);
    expect(pending.right, "Signing out… inside the panel").toBeLessThanOrEqual(box.x + box.width);
    for (const part of [...(await panel.locator("p").filter({ hasText: /\S/ }).all()), backLink(page), signOutButton(page)]) {
      const span = await textSpanOf(part);
      expect(span.left, `${part} inside the panel`).toBeGreaterThanOrEqual(box.x);
      expect(span.right, `${part} inside the panel`).toBeLessThanOrEqual(box.x + box.width);
    }
    const link = await boxOf(backLink(page));
    expect(link.x + link.width, "Back to app.gahyki.com wraps short of the panel's padding").toBeLessThanOrEqual(box.x + box.width - 16);
    const inside = await backLink(page).evaluate((node) => {
      const style = getComputedStyle(node);
      const { left, right } = node.getBoundingClientRect();
      return {
        left: left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft),
        right: right - Number.parseFloat(style.borderRightWidth) - Number.parseFloat(style.paddingRight),
      };
    });
    for (const line of await textLinesOf(backLink(page))) {
      expect(line.left, "each of its lines inside its padding").toBeGreaterThanOrEqual(inside.left - 1);
      expect(line.right, "each of its lines inside its padding").toBeLessThanOrEqual(inside.right + 1);
      expect(Math.abs((line.left + line.right) / 2 - (link.x + link.width / 2)), "each of its lines centered").toBeLessThanOrEqual(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

/** A window 256 px tall, as a desktop zoomed to 400%. */
const SHORT_WINDOW = { width: 320, height: 256 };

/** `line` is in sight in the panel, past its padding, and the panel is on screen. */
async function expectInSight(panel: Locator, line: Locator) {
  const [sheet, box] = [await boxOf(panel), await boxOf(line)];
  expect(box.y, "below the panel's top").toBeGreaterThanOrEqual(sheet.y);
  expect(sheet.y + sheet.height - (box.y + box.height), "above the panel's bottom, past its padding").toBeGreaterThanOrEqual(16);
  expect(sheet.y + sheet.height, "on screen").toBeLessThanOrEqual(SHORT_WINDOW.height);
}

test("in a window 256 px tall, as a desktop zoomed to 400%, the open panel scrolls Signing out… into sight, then a failed Sign out's error after a scroll back up, even with short names", async ({
  page,
  archive,
}) => {
  await page.setViewportSize(SHORT_WINDOW);
  archive.fail("POST", SIGN_OUT, 500, "internal", "Down.");
  const panel = await openPanel(page, archive, named);
  const release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  const status = panel.getByRole("status");
  await expect(status).toHaveText(SIGNING_OUT);
  await expectInSight(panel, status);
  // Back up, the line is under the fold again, where the error comes.
  await panel.evaluate((node) => node.scrollTo({ top: 0 }));
  const [sheet, below] = [await boxOf(panel), await boxOf(status)];
  expect(sheet.y + sheet.height - (below.y + below.height), "Signing out… under the fold").toBeLessThan(16);
  release();
  const alert = panel.getByRole("alert");
  await expect(alert).toHaveText(FAILED);
  await expectInSight(panel, alert);
});

test("in a window 256 px tall, as a desktop zoomed to 400%, a failed Sign out's error shows in sight past the longest names when the panel opens again, by itself or by hand after a scroll back up", async ({
  page,
  archive,
}) => {
  await page.setViewportSize(SHORT_WINDOW);
  archive.fail("POST", SIGN_OUT, 500, "internal", "Down.");
  const panel = await openPanel(page, archive, LONGEST);
  const release = archive.gate("POST", SIGN_OUT);
  await signOutButton(page).click();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  release();
  const alert = panel.getByRole("alert");
  await expect(alert).toHaveText(FAILED);
  await expectInSight(panel, alert);
  await panel.evaluate((node) => node.scrollTo({ top: 0 }));
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await accountButton(page).click();
  await expectInSight(panel, alert);
});

/** The page's system color `keyword` as computed, as forced colors draw it. */
const systemColor = (page: Page, keyword: "ButtonText" | "Canvas" | "GrayText") =>
  page.evaluate((name) => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = name;
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  }, keyword);

test("under forced colors the Account button and its panel are on Canvas, the person in ButtonText, every control keeps a focus outline, and Sign out on its way, and Back to app.gahyki.com meanwhile, are GrayText at full strength, not dimmed", async ({
  page,
  archive,
}) => {
  archive.fail("POST", SIGN_OUT, 500, "internal", "Down.");
  const panel = await openPanel(page, archive, named);
  const button = accountButton(page);
  const signOut = signOutButton(page);
  const release = archive.gate("POST", SIGN_OUT);
  await signOut.click();
  await expect(signOut).toHaveAttribute("aria-disabled", "true");
  await expect(signOut).toHaveCSS("opacity", "0.4");
  await page.emulateMedia({ forcedColors: "active" });
  const [canvas, buttonText, gray] = [await systemColor(page, "Canvas"), await systemColor(page, "ButtonText"), await systemColor(page, "GrayText")];
  await expect(button).toHaveCSS("background-color", canvas);
  await expect(panel).toHaveCSS("background-color", canvas);
  for (const stroke of [button.locator("circle"), button.locator("path")]) {
    await expect(stroke).toHaveCSS("stroke", buttonText);
  }
  const waiting = [signOut, backLink(page)];
  for (const control of waiting) {
    await expect(control).toHaveCSS("opacity", "1");
    await expect(control).toHaveCSS("color", gray);
    await expect(control).toHaveCSS("border-top-color", gray);
  }
  release();
  await expect(panel.getByRole("alert")).toHaveText(FAILED);
  for (const control of waiting) {
    await expect(control).toHaveAttribute("aria-disabled", "false");
    await expect(control).not.toHaveCSS("color", gray);
  }
  for (const control of [signOut, backLink(page), button]) {
    await control.focus();
    await expect(control).toHaveCSS("outline-style", "solid");
  }
});

test("on a desktop the panel is 288 px wide, as on a wide phone, and opens under the button, at its right edge", async ({ page, archive, isMobile }) => {
  test.skip(isMobile, "desktop only");
  const panel = await openPanel(page, archive);
  const button = await boxOf(accountButton(page));
  const box = await boxOf(panel);
  expect(button.width).toBe(36);
  expect((await boxOf(accountButton(page).locator("svg"))).width).toBe(18);
  expect(box.width).toBe(288);
  expect(box.y).toBeGreaterThanOrEqual(button.y + button.height);
  expect(box.x + box.width).toBe(button.x + button.width);
  // The button and its person change size at the same width: Tailwind's sm, 640 px.
  for (const [width, size, glyph] of [
    [640, 36, 18],
    [639, 44, 22],
  ] as const) {
    await page.setViewportSize({ width, height: 720 });
    expect((await boxOf(accountButton(page))).width, `the button at ${width} px`).toBe(size);
    expect((await boxOf(accountButton(page).locator("svg"))).width, `the person at ${width} px`).toBe(glyph);
  }
});

test("the panel stays above the page's own layers: where the Uploads panel lies under it, Sign out still takes the click", async ({
  page,
  archive,
  isMobile,
}) => {
  await page.setViewportSize({ width: isMobile ? 320 : 700, height: 260 });
  archive.account = named;
  await page.goto("/");
  await page.locator('input[type="file"]').setInputFiles({ name: "page.html", mimeType: "text/html", buffer: Buffer.from("<p>") });
  const uploads = page.getByRole("region", { name: "Uploads" });
  await expect(uploads.getByRole("alert")).toBeVisible();
  await accountButton(page).click();
  // On a phone this short, Sign out is below the panel's fold.
  await signOutButton(page).scrollIntoViewIfNeeded();
  const under = await boxOf(uploads);
  const button = await boxOf(signOutButton(page));
  const x = button.x + button.width / 2;
  const y = button.y + button.height / 2;
  expect(x > under.x && x < under.x + under.width && y > under.y && y < under.y + under.height, "the Uploads panel lies under Sign out").toBe(true);
  expect(await page.evaluate(([px, py]) => document.elementFromPoint(px ?? 0, py ?? 0)?.textContent, [x, y])).toBe("Sign out");
  await signOutButton(page).click();
  await expect(page.getByRole("heading", { name: "You're not signed in" })).toBeFocused();
});
