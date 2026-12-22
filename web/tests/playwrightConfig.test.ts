import assert from "node:assert/strict";
import { test } from "node:test";

// The mocked UI tests' browser stays off the network, so a link a spec follows reaches one of its routes or nothing,
// never a real site. The e2e projects, which run against the real web, api and store, are left out.

const CONFIG_URL = new URL("../../playwright.config.ts", import.meta.url).href;
/** No name resolves but 127.0.0.1, and the environment's proxy, if any, goes unused. */
const OFFLINE = ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--proxy-server=direct://"];

type Project = { name: string; testMatch?: unknown; use?: { launchOptions?: { args?: string[] } } };

test("every mocked project's browser resolves only 127.0.0.1 and takes no proxy from the environment", async () => {
  const { default: config } = await import(CONFIG_URL);
  const mocked = (config.projects as Project[]).filter((project) => !String(project.testMatch ?? "").startsWith("e2e/"));
  const names = mocked.map(({ name }) => name);
  assert.ok(names.includes("desktop") && names.includes("phone"), `the mocked projects: ${names.join(", ")}`);
  for (const project of mocked) {
    assert.deepEqual(project.use?.launchOptions?.args, OFFLINE, project.name);
  }
});
