import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  type Response,
  test as base,
} from "@playwright/test";
import { AssetListResponse, ViewGrantResponse } from "../../web/src/contract/assets.ts";
import { storeControlUrl, webUrl } from "../ports.ts";

export type PickedFile = { name: string; mimeType: string; buffer: Buffer };

/** A file from the store's test fixtures (store/src/test/resources/fixtures). */
export async function fixture(name: string, mimeType: string, as = name): Promise<PickedFile> {
  const file = new URL(`../../store/src/test/resources/fixtures/${name}`, import.meta.url);
  return { name: as, mimeType, buffer: await readFile(file) };
}

/**
 * What no answer and no page may ever hold: the store's data dir, whose name
 * scripts/ui.sh makes a random marker. Empty when the run has no data dir set.
 */
export function leakNeedles(): string[] {
  const dir = process.env.ARCHIVE_STORE_DATA_DIR?.trim();
  return dir ? [path.resolve(dir), path.basename(dir)] : [];
}

/** Fails when the text holds the store's data dir or its name. */
export function expectNoLeak(text: string, what: string): void {
  for (const needle of leakNeedles()) {
    expect(text.includes(needle), `${what} names the store's data dir`).toBe(false);
  }
}

/** What a caller sees of an answer it asked for itself. */
export type Answer = Pick<APIResponse, "status" | "headers" | "body">;

async function answerText(answer: Answer): Promise<string> {
  const headers = Object.entries(answer.headers())
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");
  return `${answer.status()}\n${headers}\n${(await answer.body()).toString("latin1")}`;
}

/**
 * Checks an answer the test asked for itself (page.request, request), which
 * watched never sees, for the store's data dir: its status, headers and body.
 * Gives the answer back.
 */
export async function checked<T extends Answer>(answer: T | Promise<T>, what: string): Promise<T> {
  const got = await answer;
  expectNoLeak(await answerText(got), what);
  return got;
}

/** CI provides everything a spec skips without, so there a missing one fails the spec instead. */
export function expectInCi(present: boolean, what: string): void {
  if (process.env.GITHUB_ACTIONS === "true") {
    expect(present, `CI provides ${what}`).toBe(true);
  }
}

/** Skips the test without what it needs; in CI fails it instead. */
export function needs(present: boolean, what: string): void {
  expectInCi(present, what);
  test.skip(!present, `needs ${what}`);
}

async function responseText(response: Response): Promise<string> {
  const headers = Object.entries(await response.allHeaders())
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");
  const body = await response.body().catch(() => Buffer.alloc(0));
  return `${response.url()}\n${headers}\n${body.toString("latin1")}`;
}

/** Checks every http(s) answer any page of the context gets (api, store or web) for the store's data dir, until the wait it returns ends; await it. */
export function watchAnswers(context: BrowserContext): () => Promise<void> {
  expect(leakNeedles().length, "ARCHIVE_STORE_DATA_DIR must name the e2e store's data dir").toBeGreaterThan(0);
  const answers: Promise<void>[] = [];
  const onResponse = (response: Response) => {
    // Only http and https: Chromium's own pages (its PDF viewer's) can still be loading when a spec closes the page.
    if (!/^https?:/.test(response.url())) {
      return;
    }
    answers.push(responseText(response).then((text) => expectNoLeak(text, `${response.request().method()} ${response.url()}`)));
  };
  context.on("response", onResponse);
  // Answers that come while these are read are read too; then it stops, so once the wait passes none is still being read when the context closes.
  return async () => {
    try {
      for (let read = 0; read < answers.length; ) {
        const upTo = answers.length;
        await Promise.all(answers.slice(read, upTo));
        read = upTo;
      }
    } finally {
      context.off("response", onResponse);
    }
  };
}

/**
 * Every test fails on page errors and CSP refusals, like the mocked specs, and
 * on any answer its pages got or a page that names the store's data dir.
 */
export const test = base.extend<{ watched: Page }>({
  watched: async ({ page }, use) => {
    const answered = watchAnswers(page.context());
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error" && /Content Security Policy/i.test(message.text())) {
        problems.push(`csp: ${message.text()}`);
      }
    });
    await use(page);
    if (!page.isClosed()) {
      expectNoLeak(await page.content(), "the page");
    }
    await answered();
    expect(problems).toEqual([]);
  },
});

export { expect };

export const fileList = (page: Page) => page.getByRole("list", { name: "Folders and files" });
export const fileRows = (page: Page) => fileList(page).getByRole("button");

/** A unique folder name, so specs running at once never share one. */
export function uniqueName(prefix: string): string {
  return `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Makes a public folder in Public with the New folder button and opens it; gives back its id. */
export async function newFolder(page: Page, name: string): Promise<string> {
  await page.goto("/");
  await page.getByRole("button", { name: "New folder" }).click();
  const dialog = page.getByRole("dialog", { name: "New folder in Public" });
  await dialog.getByLabel("Folder name").fill(name);
  await dialog.getByRole("button", { name: "Make folder" }).click();
  await expect(dialog).toHaveCount(0);
  await fileList(page).getByRole("link", { name: new RegExp(escapeRegExp(name)) }).click();
  await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
  return new URL(page.url()).searchParams.get("folder") ?? "";
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Picks the files, one upload at a time, and waits until each says Uploaded. */
export async function upload(page: Page, files: PickedFile[]): Promise<void> {
  for (const file of files) {
    await page.locator('input[type="file"]').setInputFiles(file);
    await expect(uploadItem(page, file.name)).toHaveAttribute("data-upload-state", "done", { timeout: 30_000 });
  }
}

export function uploadItem(page: Page, name: string): Locator {
  return page
    .getByRole("region", { name: "Uploads" })
    .locator("li")
    .filter({ has: page.getByText(name, { exact: true }) });
}

export async function select(page: Page, name: string): Promise<Locator> {
  await fileList(page).getByRole("button", { name: new RegExp(`^\\S*\\s*${escapeRegExp(name)}`) }).click();
  const details = page.getByRole("complementary", { name });
  await expect(details).toBeVisible();
  return details;
}

/** Selects the file and presses View in its details. */
export async function openViewer(page: Page, name: string): Promise<Locator> {
  const details = await select(page, name);
  await details.getByRole("button", { name: "View", exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  return dialog;
}

export function detail(details: Locator, label: string): Locator {
  return details
    .locator("dl > div")
    .filter({ has: details.page().locator("dt", { hasText: new RegExp(`^${label}$`) }) })
    .locator("dd");
}

/** State-changing api calls need the web's Origin, like the app's own. */
export function apiHeaders(origin = webUrl): Record<string, string> {
  return { origin, "content-type": "application/json" };
}

/** The view grant the api gives the signed-in owner for the only file in the open folder. */
export async function viewOfOnlyFile(request: APIRequestContext, folderId: string): Promise<ViewGrantResponse> {
  const listing = AssetListResponse.parse(await (await checked(request.get(`/api/folders/${folderId}/assets`), "the listing")).json());
  const assetId = listing.assets[0]?.id ?? "";
  const view = await checked(request.post(`/api/assets/${assetId}/view`, { headers: apiHeaders() }), "the view grant");
  return ViewGrantResponse.parse(await view.json());
}

export const storeControl = {
  async checks(): Promise<string[]> {
    const answer = await fetch(`${storeControlUrl}/health-checks`);
    return ((await answer.json()) as { times: string[] }).times;
  },
  async stop(): Promise<void> {
    expect((await fetch(`${storeControlUrl}/stop`, { method: "POST" })).status).toBe(204);
  },
  async start(): Promise<void> {
    expect((await fetch(`${storeControlUrl}/start`, { method: "POST" })).status).toBe(204);
  },
};

/**
 * Runs SQL in the run's Postgres container (scripts/ui.sh names it in
 * ARCHIVE_E2E_PG_CONTAINER); null when there is none, so the caller can skip.
 * Only for values the test makes itself.
 */
export function psql(sql: string): string | null {
  const container = process.env.ARCHIVE_E2E_PG_CONTAINER;
  if (!container) {
    return null;
  }
  return execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt"], {
    input: sql,
    encoding: "utf8",
  });
}

/** How many deletes of the blob the api still owes the store. */
export function queuedDeletes(blobId: string): string {
  const count = psql(`select count(*) from blob_deletions where blob_id = '${blobId}'`);
  expect(count, "needs the run's Postgres container (scripts/ui.sh sets ARCHIVE_E2E_PG_CONTAINER)").not.toBeNull();
  return count?.trim() ?? "";
}
