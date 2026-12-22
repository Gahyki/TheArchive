/**
 * Response headers for the built web app: vite preview's, with the local store, and the deployed ones
 * (vercel.ts, through web/deployedStore.ts), with the ARCHIVE_STORE_URL setting, or null when it is unset.
 * The store is the only other origin the page may reach: for grant-bearing
 * fetches, images and media. PDFs open in a new tab on the store's origin.
 * data: in img-src is for the page's empty favicon.
 */
export function webSecurityHeaders(storeUrl: string | null): Record<string, string> {
  const store = storeUrl === null ? null : new URL(storeUrl).origin;
  const sources = (...own: string[]) => [...own, ...(store === null ? [] : [store])].join(" ");
  const directives = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src ${sources("'self'", "data:")}`,
    `media-src ${sources("'self'")}`,
    `connect-src ${sources("'self'")}`,
    "font-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(store?.startsWith("https:") ? ["upgrade-insecure-requests"] : []),
  ];
  return {
    "Content-Security-Policy": directives.join("; "),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  };
}
