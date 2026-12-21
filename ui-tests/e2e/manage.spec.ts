import type { APIRequestContext, APIResponse, Page } from "@playwright/test";
import { storeUrl } from "../ports.ts";
import {
  checked,
  escapeRegExp,
  expect,
  fileList,
  fileRows,
  fixture,
  newFolder,
  openViewer,
  queuedDeletes,
  select,
  test,
  uniqueName,
  upload,
  viewOfOnlyFile,
} from "./support.ts";

// Deletes, renames and moves on the real api and store: a deleted file's bytes leave the PC, and a
// renamed or moved one still opens, under its new name.

function fromStore(request: APIRequestContext, url: string, headers: Record<string, string> = {}): Promise<APIResponse> {
  expect(new URL(url).origin).toBe(storeUrl);
  return checked(request.get(url, { headers }), `GET ${new URL(url).pathname}`);
}

async function openPdfLink(page: Page, name: string): Promise<string> {
  const viewer = await openViewer(page, name);
  const href = (await viewer.getByRole("link", { name: "Open PDF" }).getAttribute("href")) ?? "";
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toHaveCount(0);
  return href;
}

test("deleting a file removes it from the PC too: its old grant gets the store's 404, and its folder can then go", async ({
  watched: page,
  request,
}) => {
  const name = uniqueName("Delete");
  const folderId = await newFolder(page, name);
  await upload(page, [await fixture("one-page.pdf", "application/pdf", "old statement.pdf")]);
  const view = await viewOfOnlyFile(page.request, folderId);
  const info = `${storeUrl}/blobs/${view.blobId}`;
  const original = `${info}/original?grant=${encodeURIComponent(view.grant)}`;
  const bearer = { authorization: `Bearer ${view.grant}` };
  expect((await fromStore(request, info, bearer)).status(), "the blob is on the PC").toBe(200);
  expect((await fromStore(request, original)).status()).toBe(200);

  const details = await select(page, "old statement.pdf");
  await details.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete old statement.pdf?" });
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(fileRows(page)).toHaveCount(0);

  expect((await checked(page.request.get(`/api/assets/${view.assetId}`), "the deleted file")).status()).toBe(404);
  const gone = await fromStore(request, info, bearer);
  expect(gone.status(), "the store no longer has the blob").toBe(404);
  expect(await gone.json()).toEqual({ error: { code: "not_found", message: "No such blob." } });
  expect((await fromStore(request, original)).status()).toBe(404);
  expect(queuedDeletes(view.blobId), "nothing is left for a later catch-up").toBe("0");

  await page.getByRole("button", { name: "Delete folder" }).click();
  const confirmFolder = page.getByRole("dialog", { name: `Delete ${name}?` });
  await confirmFolder.getByRole("button", { name: "Delete folder" }).click();
  await expect(confirmFolder).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 2, name: "Public" })).toBeVisible();
  await page.reload();
  await expect(fileList(page).or(page.getByText("This folder is empty."))).toBeVisible();
  await expect(page.getByText("Loading folders…")).toHaveCount(0);
  const link = new RegExp(escapeRegExp(name));
  await expect(page.getByRole("navigation", { name: "Folders" }).getByRole("link", { name: link })).toHaveCount(0);
  await expect(fileList(page).getByRole("link", { name: link })).toHaveCount(0);
  expect((await checked(page.request.get(`/api/folders/${folderId}/assets`), "the deleted folder")).status()).toBe(404);
  expect(JSON.stringify(await (await checked(page.request.get("/api/folders"), "the folders")).json())).not.toContain(folderId);
});

test("a renamed file opens under its new name, a moved one from its new folder, and a renamed and moved folder keeps both after a reload", async ({
  watched: page,
  request,
}) => {
  const a = uniqueName("Rename A");
  const b = uniqueName("Rename B");
  const b2 = uniqueName("Rename B2");
  const bId = await newFolder(page, b);
  await newFolder(page, a);
  await upload(page, [await fixture("one-page.pdf", "application/pdf", "scan.pdf")]);

  let details = await select(page, "scan.pdf");
  await details.getByRole("button", { name: "Rename" }).click();
  const rename = page.getByRole("dialog", { name: "Rename file" });
  await rename.getByLabel("File name").fill("Tax 2025.pdf");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(rename).toHaveCount(0);
  const renamed = await fromStore(request, await openPdfLink(page, "Tax 2025.pdf"));
  expect(renamed.status()).toBe(200);
  expect(renamed.headers()["content-disposition"]).toMatch(/^inline; filename="Tax 2025\.pdf"/);

  details = await select(page, "Tax 2025.pdf");
  await details.getByRole("button", { name: "Move" }).click();
  const move = page.getByRole("dialog", { name: "Move Tax 2025.pdf" });
  await move.getByRole("radio", { name: `Public / ${b}`, exact: true }).check();
  await move.getByRole("button", { name: "Move" }).click();
  await expect(move).toHaveCount(0);
  await expect(fileRows(page)).toHaveCount(0);

  await page.goto(`/?folder=${bId}`);
  await expect(page.getByRole("heading", { level: 2, name: b })).toBeVisible();
  const moved = await fromStore(request, await openPdfLink(page, "Tax 2025.pdf"));
  expect(moved.status()).toBe(200);
  expect(moved.headers()["content-disposition"]).toMatch(/^inline; filename="Tax 2025\.pdf"/);

  await page.getByRole("button", { name: "Rename folder" }).click();
  const renameFolder = page.getByRole("dialog", { name: "Rename folder" });
  await renameFolder.getByLabel("Folder name").fill(b2);
  await renameFolder.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByRole("heading", { level: 2, name: b2 })).toBeVisible();
  await page.getByRole("button", { name: "Move folder" }).click();
  const moveFolder = page.getByRole("dialog", { name: `Move ${b2}` });
  await moveFolder.getByRole("radio", { name: `Public / ${a}`, exact: true }).check();
  await moveFolder.getByRole("button", { name: "Move" }).click();
  await expect(moveFolder).toHaveCount(0);
  const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(breadcrumb).toHaveText(`Public/${a}/${b2}`);

  await page.reload();
  await expect(breadcrumb).toHaveText(`Public/${a}/${b2}`);
  await expect(fileRows(page)).toHaveText([/Tax 2025\.pdf/]);
});
