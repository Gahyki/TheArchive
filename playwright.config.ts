import { defineConfig, devices } from "@playwright/test";
import { apiPort, storePort, storeUrl, webPort, webUrl } from "./ui-tests/ports.ts";

// The UI tests (desktop, phone) run the built app against the mock api and store in
// ui-tests/mock, so they need no servers but the web's own. Nothing here reads .env.

const common = {
  HOST: "127.0.0.1",
  ARCHIVE_SKIP_DOTENV: "1",
  ARCHIVE_WEB_PORT: String(webPort),
  ARCHIVE_API_PORT: String(apiPort),
  ARCHIVE_STORE_PORT: String(storePort),
  ARCHIVE_STORE_URL: storeUrl,
  ARCHIVE_WEB_ORIGINS: `${webUrl},http://localhost:${webPort}`,
};
/** What only the api may hold: the web gets them blank. */
const apiSecrets = { DATABASE_URL: "", ARCHIVE_GRANT_PRIVATE_KEY: "", ARCHIVE_DEV_ACCOUNT: "" };

const webServer = {
  command: `npx vite build && npx vite preview --host 127.0.0.1 --port ${webPort} --strictPort`,
  url: webUrl,
  env: { ...common, ...apiSecrets },
  reuseExistingServer: false,
  timeout: 120_000,
};

export default defineConfig({
  testDir: "./ui-tests",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    baseURL: webUrl,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
  // Never reuse: a server already on the port may be another run's.
  webServer: [webServer],
});
