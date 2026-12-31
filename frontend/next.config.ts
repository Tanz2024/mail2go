import path from "node:path";
import type { NextConfig } from "next";
import { OCR_POLICY, STATIC_HEADERS } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The Docker image runs from the collected files only (see Dockerfile.web).
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const, outputFileTracingRoot: path.resolve(import.meta.dirname ?? __dirname, "..") } : {}),
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: STATIC_HEADERS },
      { source: "/ocr/:path*", headers: [{ key: "Content-Security-Policy", value: OCR_POLICY }, { key: "Cache-Control", value: "public, max-age=86400" }] },
    ];
  },
  // Next dev rejects requests arriving through a private tunnel unless its
  // hostname is explicitly allowed. Keep this opt-in and dev-only; production
  // builds do not use this setting.
  ...(process.env.UNIMAIL_ALLOWED_DEV_ORIGIN
    ? {
        allowedDevOrigins: process.env.UNIMAIL_ALLOWED_DEV_ORIGIN
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean),
      }
    : {}),
  // Lets the full-stack test server run beside a developer's own `next dev`.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Hide the floating Next.js dev indicator so it doesn't cover UI during reviews (dev-only; never in production).
  devIndicators: false,
  // Keep old demo login links useful after the demo deployment is retired.
  // The actual demo application remains disabled in production.
  async redirects() {
    return [
      { source: "/demo/login", has: [{ type: "query", key: "role", value: "staff" }], destination: "/staff/login", permanent: false },
      { source: "/demo/login", destination: "/student/login", permanent: false },
    ];
  },
  /**
   * The browser talks to the API through this origin (/api → UniMail API), so the HttpOnly
   * session cookie is first-party and no CORS is needed. API_PROXY_TARGET is read at build/start.
   */
  async rewrites() {
    const target = (process.env.API_PROXY_TARGET || "http://127.0.0.1:4000").replace(/\/$/, "");
    return [{ source: "/api/:path*", destination: `${target}/api/:path*` }];
  },
};

export default nextConfig;
