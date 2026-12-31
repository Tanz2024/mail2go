import { Store } from "./store";

/**
 * Operator security tools (run on the API host with the database path set).
 *
 *   node backend/dist/backend/src/security-tools.js invalidate-reset-tokens [--account <id>]
 *
 * Use when reset links may have been exposed: every outstanding reset token
 * stops working and queued reset links are removed from the outbox. Users
 * simply request a new link. The action is recorded as a security event.
 */
const [command, flag, value] = process.argv.slice(2);
if (command !== "invalidate-reset-tokens" || (flag && flag !== "--account") || (flag && !value)) {
  console.error("Usage: security-tools.js invalidate-reset-tokens [--account <accountId>]");
  process.exit(2);
}
const store = new Store();
try {
  const result = store.invalidatePasswordResetTokens(value);
  console.log(JSON.stringify({ level: "info", msg: "auth.reset_tokens_invalidated", scope: value ? "account" : "all", ...result }));
} finally {
  store.close();
}
