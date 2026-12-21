import type { Page } from "@playwright/test";
import { AssetListResponse, ViewGrantResponse } from "../../web/src/contract/assets.ts";
import { STATUS_MAX_AGE_SECONDS } from "../../web/src/contract/status.ts";
import { storeUrl } from "../ports.ts";
import {
  apiHeaders,
  checked,
  detail,
  expect,
  expectNoLeak,
  fileList,
  fileRows,
  fixture,
  newFolder,
  openViewer,
  queuedDeletes,
  select,
  storeControl,
  test,
  uniqueName,
  upload,
  uploadItem,
  watchAnswers,
} from "./support.ts";

// Runs alone and last (playwright.config.ts): it stops the real store, as when the PC is turned off.

const TABS = 6;
/** The api checks once the entry is a minute old; a tab asks 2 s after that. Then a little slack. */
const NOTICE_MS = (STATUS_MAX_AGE_SECONDS + 30) * 1000;
const UNREACHABLE = "Your PC can't be reached right now. It may be off.";

const chip = (page: Page) => page.locator("[data-pc-state]");

test("the PC status follows the store off and back on, with one health check a minute for every tab; tags and deletes work meanwhile, and an upload and View fail cleanly, then finish", async ({
  browser,
  request,
}) => {
  test.setTimeout(8 * 60_000);
  const context = await browser.newContext();
  const answered = watchAnswers(context);
  const page = await context.newPage();
  const tabs = [page];
  while (tabs.length < TABS) {
    tabs.push(await context.newPage());
  }
  for (const tab of tabs) {
    await tab.goto("/");
  }
  try {
    for (const tab of tabs) {
      await expect(chip(tab)).toHaveAttribute("data-pc-state", "on");
      await expect(chip(tab)).toContainText(/Your PC is on.*checked (just now|\d+ (s|min) ago)/);
    }
    const folderId = await newFolder(page, uniqueName("PC off"));
    await upload(page, [await fixture("photo-2010-06-15.jpg", "image/jpeg", "beach.jpg"), await fixture("pixels.png", "image/png", "gone.png")]);
    const startedAt = Date.now();

    await storeControl.stop();
    for (const tab of tabs) {
      await expect(chip(tab)).toHaveAttribute("data-pc-state", "off", { timeout: NOTICE_MS });
      await expect(tab.getByRole("status").first()).toHaveText("Your PC is off");
    }

    // Browsing and tags need only the api.
    await page.reload();
    await expect(fileRows(page)).toHaveCount(2);
    await expect(page.getByText(/^Your PC is off\. Uploads need it on\./)).toBeVisible();
    const beach = await select(page, "beach.jpg");
    await expect(beach.getByText("Your PC is off. Viewing needs it on.")).toBeVisible();
    await beach.getByRole("button", { name: "Edit tags" }).click();
    const form = page.getByRole("form", { name: "Edit tags" });
    await form.getByLabel("Year").fill("2011");
    await form.getByRole("button", { name: "Save tags" }).click();
    await expect(form).toHaveCount(0);
    await expect(detail(beach, "Date taken")).toHaveText("June 15, 2011");

    // A delete answers at once and waits in Postgres for the store. The grant taken first shows when the bytes go.
    const listing = AssetListResponse.parse(await (await checked(page.request.get(`/api/folders/${folderId}/assets`), "the listing")).json());
    const goneId = listing.assets.find((asset) => asset.name === "gone.png")?.id ?? "";
    const view = await checked(page.request.post(`/api/assets/${goneId}/view`, { headers: apiHeaders() }), "a view grant with the PC off");
    const gone = ViewGrantResponse.parse(await view.json());
    const details = await select(page, "gone.png");
    await details.getByRole("button", { name: "Delete" }).click();
    const deleted = page.waitForResponse(
      (response) => response.request().method() === "DELETE" && new URL(response.url()).pathname === `/api/assets/${goneId}`,
    );
    await page.getByRole("dialog", { name: "Delete gone.png?" }).getByRole("button", { name: "Delete" }).click();
    expect((await deleted).status()).toBe(204);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(fileList(page).getByRole("button", { name: /gone\.png/ })).toHaveCount(0);
    expect(queuedDeletes(gone.blobId)).toBe("1");

    await page.locator('input[type="file"]').setInputFiles(await fixture("pixels.png", "image/png", "while off.png"));
    const whileOff = uploadItem(page, "while off.png");
    await expect(whileOff).toHaveAttribute("data-upload-state", "failed", { timeout: 45_000 });
    await expect(whileOff.getByRole("alert")).toHaveText(UNREACHABLE);

    const viewer = await openViewer(page, "beach.jpg");
    await expect(viewer.getByRole("alert")).toHaveText(UNREACHABLE);

    await storeControl.start();
    for (const tab of tabs) {
      await expect(chip(tab)).toHaveAttribute("data-pc-state", "on", { timeout: NOTICE_MS });
    }

    await viewer.getByRole("button", { name: "Try again" }).click();
    const image = viewer.locator("img");
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth)).toBe(8);
    // That view had the api ask the store about a file, so it caught up on the delete too.
    expect(queuedDeletes(gone.blobId)).toBe("0");
    const goneInfo = request.get(`${storeUrl}/blobs/${gone.blobId}`, { headers: { authorization: `Bearer ${gone.grant}` } });
    expect((await checked(goneInfo, "a deleted file's info")).status()).toBe(404);
    await viewer.getByRole("button", { name: "Close" }).click();

    await page.getByRole("region", { name: "Uploads" }).getByRole("button", { name: "Retry upload of while off.png" }).click();
    await expect(whileOff).toHaveAttribute("data-upload-state", "done", { timeout: 30_000 });
    await page.reload();
    await expect(fileList(page).getByRole("button", { name: /while off\.png/ })).toBeVisible();
    await expect(detail(await select(page, "beach.jpg"), "Date taken")).toHaveText("June 15, 2011");

    const minutes = (Date.now() - startedAt) / 60_000;
    const checks = (await storeControl.checks()).map((time) => Date.parse(time));
    const during = checks.filter((time) => time >= startedAt);
    expect(during.length, `${during.length} checks in ${minutes.toFixed(1)} min for ${TABS} tabs`).toBeLessThanOrEqual(
      Math.ceil(minutes) + 1,
    );
    expect(during.length).toBeGreaterThanOrEqual(2);
    for (let index = 1; index < checks.length; index += 1) {
      const gap = (checks[index] ?? 0) - (checks[index - 1] ?? 0);
      expect(gap, "the api's checks are at least a minute apart").toBeGreaterThanOrEqual(STATUS_MAX_AGE_SECONDS * 1000 - 500);
    }
    for (const tab of tabs) {
      expectNoLeak(await tab.content(), "a tab");
    }
    await answered();
  } finally {
    await storeControl.start();
    await context.close();
  }
});
