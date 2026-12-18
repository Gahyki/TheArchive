/**
 * Response headers for the built web app (vite preview now, vercel.json later).
 * The store is the only other origin the page may reach: for grant-bearing
 * fetches, images and media. PDFs open in a new tab on the store's origin.
 * data: in img-src is for the page's empty favicon.
 */
export function webSecurityHeaders(storeUrl: string): Record<string, string> {
  const store = new URL(storeUrl).origin;
  const directives = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: ${store}`,
    `media-src 'self' ${store}`,
    `connect-src 'self' ${store}`,
    "font-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(store.startsWith("https:") ? ["upgrade-insecure-requests"] : []),
  ];
  return {
    "Content-Security-Policy": directives.join("; "),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  };
}
