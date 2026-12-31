import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { TEST_ORGANIZATION } from "./tests/organization-env";

// Tests and every server they start may only talk to this machine (see scripts/lib/block-network.cjs).
const block = path.resolve(import.meta.dirname, "../scripts/lib/block-network.cjs");
if (!process.env.NODE_OPTIONS?.includes("block-network.cjs")) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --require "${block}"`.trim();
for (const key of ["RESEND_API_KEY", "POSTGRES_MIGRATION_URL", "DATABASE_URL"]) delete process.env[key];

for (const [key, value] of Object.entries(TEST_ORGANIZATION)) process.env[key] ??= value;

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./frontend/tests/setup.ts"],
    include: ["frontend/tests/**/*.test.{ts,tsx}"],
    exclude: ["e2e/**", "node_modules/**"],
  },
});
