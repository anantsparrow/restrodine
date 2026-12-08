import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";

// One .env for the whole repo (repo root). Real environment variables still win.
const rootEnv = join(process.cwd(), "..", "..", ".env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const api = process.env.API_INTERNAL_URL ?? "http://localhost:8890";

const config: NextConfig = {
  reactStrictMode: true,
  // Restrodine for Windows builds into its own folder (apps/desktop/scripts/stage.mjs), so it never disturbs dev.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Docker image: a self-contained server in .next/standalone (see apps/web/Dockerfile).
  ...(process.env.STANDALONE ? { output: "standalone" as const } : {}),
  poweredByHeader: false,
  devIndicators: false,
  // Dev only: let phones on the same Wi-Fi load the dev server through the hosts listed in APP_HOSTS.
  allowedDevOrigins: (process.env.APP_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
  // Requests pass through middleware, which buffers bodies up to this size: menu photos for the AI menu maker are larger than the 10 MB default.
  experimental: { middlewareClientMaxBodySize: "25mb" },
  // The app talks to the Go API through the same origin, so the session cookie stays first-party.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${api}/:path*` }];
  },
  async headers() {
    return [
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }, { key: "Content-Type", value: "application/javascript; charset=utf-8" }] },
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          ...(process.env.NODE_ENV === "production" ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
        ],
      },
    ];
  },
};

export default config;
