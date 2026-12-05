import type { NextConfig } from "next";
import { securityHeaders } from "./lib/security-headers";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  async headers() {
    // Only NEXT_PUBLIC_* values (already public in the client bundle) shape
    // these headers; no server secret is read here.
    return [
      {
        source: "/:path*",
        headers: securityHeaders(
          {
            NEXT_PUBLIC_SPEAKUP_API_URL: process.env.NEXT_PUBLIC_SPEAKUP_API_URL,
            NEXT_PUBLIC_COGNITO_USER_POOL_ID: process.env.NEXT_PUBLIC_COGNITO_USER_POOL_ID,
            NEXT_PUBLIC_COGNITO_DOMAIN: process.env.NEXT_PUBLIC_COGNITO_DOMAIN,
          },
          process.env.NODE_ENV !== "production",
        ),
      },
    ];
  },
  turbopack: {
    root: process.cwd(),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
