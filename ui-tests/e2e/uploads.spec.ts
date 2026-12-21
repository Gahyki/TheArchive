import { UploadGrantResponse } from "../../web/src/contract/uploads.ts";
import { storeUrl } from "../ports.ts";
import { apiHeaders, checked, expect, fixture, newFolder, test, uniqueName } from "./support.ts";

// The store's own CORS answers these calls from the app's page. No spec in e2e routes a request: with
// any route set, Playwright answers every CORS preflight itself and the store's would go untested
// (web/tests/e2eSpecs.test.ts checks).

test("from the app's page the store answers HEAD and DELETE on an upload, so Retry can resume and Cancel can give it up", async ({
  watched: page,
}) => {
  const folderId = await newFolder(page, uniqueName("Resume"));
  const pdf = await fixture("one-page.pdf", "application/pdf", "resume.pdf");
  const size = pdf.buffer.length;
  const half = Math.floor(size / 2);
  const created = await checked(
    page.request.post("/api/uploads", {
      headers: apiHeaders(),
      data: { folderId, name: pdf.name, size, mime: pdf.mimeType },
    }),
    "the upload",
  );
  expect(created.status()).toBe(201);
  const upload = UploadGrantResponse.parse(await created.json());

  const answers = await page.evaluate(
    async ({ url, grant, bytes }) => {
      const send = (method: string, headers: Record<string, string> = {}, body?: BodyInit) =>
        fetch(url, {
          method,
          headers: { Authorization: `Bearer ${grant}`, ...headers },
          body,
          credentials: "omit",
          cache: "no-store",
          referrerPolicy: "no-referrer",
        }).catch((error: unknown) => Promise.reject(new Error(`${method} from the app's page: ${error}`)));
      const offsets = (answer: Response) => ({
        status: answer.status,
        offset: answer.headers.get("Upload-Offset"),
        length: answer.headers.get("Upload-Length"),
      });
      const before = offsets(await send("HEAD"));
      const chunk = await send(
        "PATCH",
        { "Content-Type": "application/offset+octet-stream", "Upload-Offset": "0" },
        new Uint8Array(bytes),
      );
      const patch = { status: chunk.status, offset: chunk.headers.get("Upload-Offset") };
      const after = offsets(await send("HEAD"));
      const abort = (await send("DELETE")).status;
      const gone = offsets(await send("HEAD"));
      return { before, patch, after, abort, gone };
    },
    {
      url: `${storeUrl}/uploads/${upload.upload.id}`,
      grant: upload.grant,
      bytes: [...pdf.buffer.subarray(0, half)],
    },
  );
  expect(answers).toEqual({
    before: { status: 200, offset: "0", length: String(size) },
    patch: { status: 204, offset: String(half) },
    after: { status: 200, offset: String(half), length: String(size) },
    abort: 204,
    // Given up: the store keeps nothing of it, so the same grant would start it again from 0.
    gone: { status: 200, offset: "0", length: String(size) },
  });

  const cancelled = await checked(page.request.delete(`/api/uploads/${upload.upload.id}`, { headers: apiHeaders() }), "the cancel");
  expect(cancelled.status()).toBe(204);
});
