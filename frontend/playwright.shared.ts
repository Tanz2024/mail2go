import { join } from "node:path";
import { TEST_ORGANIZATION } from "./tests/organization-env";

/**
 * Every server a browser suite starts inherits this: it refuses connections that leave this machine, so a
 * run can never contact a live site, a sign-in provider or a real mailbox (see scripts/lib/block-network.cjs).
 */
const block = join(__dirname, "../scripts/lib/block-network.cjs");
if (!process.env.NODE_OPTIONS?.includes("block-network.cjs")) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --require "${block}"`.trim();
process.env.NEXT_TELEMETRY_DISABLED = "1";
for (const key of ["RESEND_API_KEY", "POSTGRES_MIGRATION_URL", "DATABASE_URL"]) delete process.env[key];
for (const [key, value] of Object.entries(TEST_ORGANIZATION)) process.env[key] ??= value;

/**
 * The sample organisation opens in Malay; the browser specs read the English labels. This saves the visitor's
 * language choice before the first page, exactly as the language switch does. Specs about Malay switch
 * the language themselves.
 */
export const englishStorage = (origin: string) => ({
  cookies: [],
  origins: [{ origin, localStorage: [{ name: "unimail-locale", value: "en" }] }],
});

/**
 * Test browsers can reach this machine only. Some demo pages redirect to a public website; without this,
 * a test run could load it and submit sign-in forms there.
 */
export const localOnly = {
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"],
};
