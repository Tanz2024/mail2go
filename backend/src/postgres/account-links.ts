import { terms, tt } from "../../../frontend/src/lib/organization";
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { config } from "../config";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { ACCOUNT_LINK_KEY_PREFIX, ACCOUNT_LINK_SCRUBBED_BODY } from "./outbox";
import { renderBrandedEmail } from "../email/design";

/**
 * Local Mail2Go accounts (staging/fallback mode): single-use activation and
 * password-reset links, delivered through the transactional outbox.
 *
 * Both link kinds share `postgres_password_reset_tokens` (only SHA-256 hashes
 * are stored). What a link does follows from the account: a provisioned
 * account with no usable password is activated, otherwise its password is
 * reset. Neither changes roles, memberships or permission grants — access
 * still comes only from the approved student/staff records.
 *
 * The raw link has to reach the mail provider, so it sits in the outbox body
 * only until the message is sent, fails terminally or is superseded; then the
 * body is scrubbed (see PostgresOutboxWorker).
 */

export type AccountLinkPurpose = "activation" | "reset";
export class AccountLinkError extends Error {
  constructor(readonly code: "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "INVALID_TOKEN" | "WEAK_PASSWORD", message: string) { super(message); }
}

/** Placeholder hash for provisioned accounts that have not been activated: never matches a password. */
export const UNACTIVATED_PASSWORD_HASH = "!unactivated";
/** Accounts that sign in only through the institutional provider: Mail2Go never sets or resets their password. */
export const SSO_ONLY_PASSWORD_HASH = "!sso-only";
const RESET_TTL_MS = 30 * 60_000;
const ACTIVATION_TTL_MS = Math.max(15, Number(process.env.UNIMAIL_ACTIVATION_TTL_MINUTES ?? 24 * 60) || 24 * 60) * 60_000;
const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const usable = (passwordHash: string) => passwordHash.startsWith("scrypt:");

export function hashLocalPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

async function audit(tx: PostgresTransactionContext, actorId: string | null, action: string, metadata: Record<string, unknown> = {}) {
  await tx.query(`INSERT INTO audit_events (id,actor_id,action,entity_type,metadata,event_hash) VALUES ($1,$2,$3,'authentication',$4::jsonb,$5)`, [id("audit"), actorId, action, JSON.stringify(metadata), sha256(`${id("event")}:${action}`)]);
}

/** Cancels links still waiting in the outbox for this account and removes the raw link from them. */
async function scrubPendingLinks(tx: PostgresTransactionContext, accountId: string, reason: string) {
  await tx.query(`UPDATE email_outbox SET status='cancelled',body=$2,last_error=$3,next_attempt_at=NULL WHERE idempotency_key LIKE $1 AND status IN ('pending','failed') AND body<>$2`, [`${ACCOUNT_LINK_KEY_PREFIX}${accountId}:%`, ACCOUNT_LINK_SCRUBBED_BODY, reason]);
}

function linkEmail(purpose: AccountLinkPurpose, name: string, url: string) {
  const hello = `Hello ${name || "there"},`;
  const separate = terms("Your Mail2Go password is separate from your university or Outlook password. Mail2Go will never ask you for your university password.");
  const sign = terms("Thank you,\nMail2Go Parcel Services");
  const body = purpose === "activation"
    ? tt`${hello}\n\nYour parcel centre has set up a Mail2Go account for you. To activate it, open this link within ${Math.round(ACTIVATION_TTL_MS / 3_600_000)} hours and create a Mail2Go password:\n\n${url}\n\nThe link works once. ${separate}\n\nIf you were not expecting this email, you can ignore it — nothing changes until the link is used.\n\n${sign}`
    : tt`${hello}\n\nWe received a request to reset your Mail2Go password. Open this link within 30 minutes to choose a new one:\n\n${url}\n\nThe link works once, and signing in again will be required on all your devices. ${separate}\n\nIf you did not request this, you can ignore this email.\n\n${sign}`;
  return { subject: purpose === "activation" ? terms("Mail2Go — Activate your account") : terms("Mail2Go — Reset your password"), body, url };
}

function accountHtml(subject: string, body: string, url: string) { return renderBrandedEmail({ subject, body, action: { label: terms("Open Mail2Go"), url } }); }

interface LinkAccount { id: string; subject_id: string; password_hash: string; email: string; display_name: string | null; }

/** `handOver`: the operator passes the link on, so nothing is queued for sending. */
async function issueLink(tx: PostgresTransactionContext, account: LinkAccount, actorId: string | null, handOver = false): Promise<string> {
  // Defence in depth: callers already route SSO-only accounts elsewhere.
  if (account.password_hash === SSO_ONLY_PASSWORD_HASH) throw new AccountLinkError("CONFLICT", terms("This account signs in with the university account."));
  const purpose: AccountLinkPurpose = usable(account.password_hash) ? "reset" : "activation";
  const token = randomBytes(32).toString("base64url");
  const tokenId = id("acctlink");
  await tx.query(`UPDATE postgres_password_reset_tokens SET used_at=now() WHERE account_id=$1 AND used_at IS NULL`, [account.id]);
  await scrubPendingLinks(tx, account.id, "superseded");
  await tx.query(`INSERT INTO postgres_password_reset_tokens (id,account_id,token_hash,expires_at) VALUES ($1,$2,$3,$4)`, [tokenId, account.id, sha256(token), new Date(Date.now() + (purpose === "activation" ? ACTIVATION_TTL_MS : RESET_TTL_MS))]);
  const path = purpose === "activation" ? "activate" : "reset-password";
  const url = `${config.webUrl}/${path}?token=${encodeURIComponent(token)}`;
  const email = linkEmail(purpose, account.display_name ?? "", url);
  // notification_id stays NULL: account mail is not a student parcel notification and never appears in parcel outbox views.
  if (!handOver) await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,html_body,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,NULL,$2,$3,$4,$5,'pending',0,now(),$6,now())`, [id("outbox"), account.email, email.subject, email.body, accountHtml(email.subject, email.body, email.url), `${ACCOUNT_LINK_KEY_PREFIX}${account.id}:${tokenId}`]);
  await audit(tx, actorId ?? account.subject_id, purpose === "activation" ? "auth.activation_link_issued" : "auth.password_reset_requested", { accountId: account.id, issuedBy: handOver ? "operator" : actorId ? "administrator" : "self_service" });
  return url;
}

// The recipient is the verified email on the user record, never the free-text login identifier.
const ACCOUNT_SELECT = `SELECT la.id,la.subject_id,la.password_hash,u.email,u.display_name FROM legacy_auth_accounts la JOIN users u ON u.id=la.subject_id`;

/** Public "forgot password": returns nothing the caller may reveal. Unknown, disabled or inactive accounts are silently ignored. */
export async function requestAccountLink(db: PostgresConnection, email: string): Promise<void> {
  await db.transaction(async (tx) => {
    const result = await tx.query<LinkAccount>(`${ACCOUNT_SELECT} WHERE lower(la.email)=lower($1) AND la.disabled=false AND u.status='active' FOR UPDATE OF la`, [email.trim()]);
    const account = result.rows[0];
    if (!account) return;
    if (account.password_hash === SSO_ONLY_PASSWORD_HASH) {
      // No link: university-account users recover through the university, not through Mail2Go.
      const day = new Date().toISOString().slice(0, 10);
      await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,NULL,$2,$3,$4,'pending',0,now(),$5,now()) ON CONFLICT DO NOTHING`, [id("outbox"), account.email, terms("Mail2Go — How to sign in"),
        tt`Hello ${account.display_name || "there"},\n\nSomeone asked to create or recover a Mail2Go account for this address. You already have one: sign in on Mail2Go with "Sign in with your university account".\n\nIf you've forgotten your university password, use your university's official account recovery service. Mail2Go never asks for or resets your university password.\n\nIf you didn't ask for this, you can ignore this email.\n\nThank you,\nMail2Go Parcel Services`, `sso-signin-hint:${account.id}:${day}`]);
      await audit(tx, account.subject_id, "auth.sso_signin_hint_sent", { accountId: account.id });
      return;
    }
    await issueLink(tx, account, null);
  });
}

/** For an operator on the server: a one-time link to hand over, for installations without email. */
export async function createHandoverLink(tx: PostgresTransactionContext, email: string): Promise<string> {
  const account = (await tx.query<LinkAccount>(`${ACCOUNT_SELECT} WHERE lower(la.email)=lower($1) AND la.disabled=false AND u.status='active' FOR UPDATE OF la`, [email.trim()])).rows[0];
  if (!account) throw new AccountLinkError("NOT_FOUND", `No active account for ${email}.`);
  return issueLink(tx, account, null, true);
}

/**
 * Administrator-issued activation for a provisioned account. Requires an
 * active `admin.identity.manage` grant covering the account: university or
 * campus scope for students; for staff additionally their own centre.
 */
export async function issueActivation(db: PostgresConnection, actorId: string, accountId: string): Promise<void> {
  let denied: { accountId: string; subjectId: string } | null = null;
  await db.transaction(async (tx) => {
    const result = await tx.query<LinkAccount & { disabled: boolean; status: string; campus_id: string | null; centre_id: string | null; university_id: string | null }>(`${ACCOUNT_SELECT.replace("SELECT ", "SELECT la.disabled,u.status,COALESCE(stu.campus_id,cc.campus_id) AS campus_id,sp.collection_centre_id AS centre_id,cp.university_id,")} LEFT JOIN student_profiles stu ON stu.user_id=u.id LEFT JOIN staff_profiles sp ON sp.user_id=u.id LEFT JOIN collection_centres cc ON cc.id=sp.collection_centre_id LEFT JOIN campuses cp ON cp.id=COALESCE(stu.campus_id,cc.campus_id) WHERE la.id=$1 FOR UPDATE OF la`, [accountId]);
    const account = result.rows[0];
    const allowed = account?.campus_id ? await tx.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM permission_grants WHERE user_id=$1 AND permission='admin.identity.manage' AND revoked_at IS NULL AND ((scope_type='university' AND scope_id=$2) OR (scope_type='campus' AND scope_id=$3) OR (scope_type='centre' AND scope_id=$4))) AS ok`, [actorId, account.university_id, account.campus_id, account.centre_id]) : undefined;
    // Same answer for "no such account" and "outside your scope", so scope can't be probed.
    if (!account || !allowed?.rows[0]?.ok) throw new AccountLinkError("NOT_FOUND", "Account not found.");
    if (account.disabled || account.status !== "active") throw new AccountLinkError("CONFLICT", "This account is deactivated.");
    if (usable(account.password_hash)) throw new AccountLinkError("CONFLICT", "This account is already activated. The user can reset their password instead.");
    if (account.password_hash === SSO_ONLY_PASSWORD_HASH) { denied = { accountId: account.id, subjectId: account.subject_id }; return; }
    await issueLink(tx, account, actorId);
  });
  if (denied) {
    const d = denied as { accountId: string; subjectId: string };
    await db.transaction((tx) => audit(tx, actorId, "auth.activation_denied", { accountId: d.accountId, reason: "sso_only_account" }));
    throw new AccountLinkError("CONFLICT", terms("This account signs in with the university account. Mail2Go passwords can't be set for it."));
  }
}

/** Consumes an activation or reset link once, sets the Mail2Go password and signs out every existing session. */
export async function completeAccountLink(db: PostgresConnection, token: string, password: string, now = new Date()): Promise<AccountLinkPurpose> {
  const outcome = await db.transaction(async (tx): Promise<AccountLinkPurpose | "denied"> => {
    const consumed = await tx.query<{ account_id: string }>(`UPDATE postgres_password_reset_tokens SET used_at=$2 WHERE token_hash=$1 AND used_at IS NULL AND expires_at>$2 RETURNING account_id`, [sha256(token), now]);
    const accountId = consumed.rows[0]?.account_id;
    const account = accountId ? (await tx.query<LinkAccount & { student_number: string | null }>(`${ACCOUNT_SELECT.replace("SELECT ", "SELECT stu.student_number,")} LEFT JOIN student_profiles stu ON stu.user_id=u.id WHERE la.id=$1 AND la.disabled=false AND u.status='active' FOR UPDATE OF la`, [accountId])).rows[0] : undefined;
    if (!account) throw new AccountLinkError("INVALID_TOKEN", "This link is invalid or has expired. Request a new one.");
    if (account.password_hash === SSO_ONLY_PASSWORD_HASH) {
      // A link issued before the account became SSO-only: burn every outstanding link (committed), refuse generically.
      await tx.query(`UPDATE postgres_password_reset_tokens SET used_at=$2 WHERE account_id=$1 AND used_at IS NULL`, [account.id, now]);
      await scrubPendingLinks(tx, account.id, "sso_only");
      await audit(tx, account.subject_id, "auth.password_link_denied", { accountId: account.id, reason: "sso_only_account" });
      return "denied";
    }
    const lowered = password.trim().toLowerCase();
    if ([account.email, account.email.split("@")[0], account.student_number].some((v) => v && v.toLowerCase() === lowered)) {
      // Roll back so the link stays usable for a better password.
      throw new AccountLinkError("WEAK_PASSWORD", terms("Choose a password that is not your email address or student ID."));
    }
    const purpose: AccountLinkPurpose = usable(account.password_hash) ? "reset" : "activation";
    await tx.query(`UPDATE legacy_auth_accounts SET password_hash=$2 WHERE id=$1`, [account.id, hashLocalPassword(password)]);
    await tx.query(`DELETE FROM legacy_auth_sessions WHERE account_id=$1`, [account.id]);
    await scrubPendingLinks(tx, account.id, "consumed");
    await audit(tx, account.subject_id, purpose === "activation" ? "auth.account_activated" : "auth.password_reset_completed", { accountId: account.id });
    return purpose;
  });
  // Same reply as an unknown or expired link: the caller learns nothing about the account.
  if (outcome === "denied") throw new AccountLinkError("INVALID_TOKEN", "This link is invalid or has expired. Request a new one.");
  return outcome;
}
