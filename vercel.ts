import { deployedWebHeaders } from "./web/deployedStore.ts";

// What Vercel deploys, run at build time. The ARCHIVE_STORE_URL setting is the only value read: it adds the
// store's origin to the web's CSP, and unset every source is 'self'. Only `config`: Vercel's CLI takes `default`
// first (compile-vercel-config.ts).
export const config = {
  git: {
    deploymentEnabled: {
      "**": false,
      main: true,
    },
  },
  services: {
    web: {
      root: "./",
      framework: "vite",
      installCommand: "npm ci --include=dev",
      buildCommand: "npm run build && bash scripts/check-web-build.sh dist",
      outputDirectory: "dist",
      headers: [
        {
          source: "/(.*)",
          headers: deployedWebHeaders(process.env.ARCHIVE_STORE_URL),
        },
        {
          source: "/assets/(.+)",
          headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
        },
      ],
    },
    api: {
      root: "./",
      runtime: "container",
      entrypoint: "api/Dockerfile",
    },
  },
  rewrites: [
    { source: "/api", destination: { service: "api" } },
    { source: "/api/(.*)", destination: { service: "api" } },
    { source: "/(.*)", destination: { service: "web" } },
  ],
};
