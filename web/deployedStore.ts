import { webSecurityHeaders } from "./csp.js";

// The api keeps grants off for any other store URL by the same rule (EnvValues.isPublicHttpsOrigin).
const PUBLIC_HTTPS_ORIGIN =
  /^https:\/\/((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?::([0-9]{1,5}))?$/;

/**
 * The deployed ARCHIVE_STORE_URL: null when unset or blank, else an https origin whose host is a name, not an IP
 * address or localhost (openapi/cases/store-url.json); the form only, not whether the name is public. Anything else
 * stops the build with a fixed sentence. No new URL() before the check: its error holds the value. ASCII blanks
 * only: the api's trim keeps a BOM, which then stops its start.
 */
export function deployedStoreUrl(value: string | undefined): string | null {
  const trimmed = value?.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "") ?? "";
  if (trimmed === "") {
    return null;
  }
  const url = trimmed.replace(/\/+$/, "");
  const match = url.match(PUBLIC_HTTPS_ORIGIN);
  const host = match?.[1]?.toLowerCase() ?? "";
  const port = match?.[2] === undefined ? 443 : Number(match[2]);
  if (!match || host.endsWith(".localhost") || port < 1 || port > 65535) {
    throw new Error(
      "ARCHIVE_STORE_URL must be the store's https origin with a public host name, like https://store.example.com: no IP address, localhost, path, query or user.",
    );
  }
  return url;
}

/** The web's headers on every path, as vercel.ts lists them. */
export function deployedWebHeaders(storeUrl: string | undefined): { key: string; value: string }[] {
  return Object.entries(webSecurityHeaders(deployedStoreUrl(storeUrl))).map(([key, value]) => ({ key, value }));
}
