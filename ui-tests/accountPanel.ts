import type { Locator, Page } from "@playwright/test";

// The header's Account button and its panel, as the mocked specs and both end-to-end runs read them. Locators only:
// ui-tests/e2e imports this, and nothing it imports may route a request (web/tests/e2eSpecs.test.ts).

export const accountButton = (page: Page) => page.getByRole("banner").getByRole("button", { name: "Account", exact: true });

export const accountPanel = (page: Page) => page.getByRole("region", { name: "Account" });

/** Who a panel says is signed in, line by line, as TheWeb's own app-host specs read its Account tab. */
export const whoIn = (panel: Locator, email: string) => panel.getByText(email, { exact: true }).locator("..").locator(":scope > *");
