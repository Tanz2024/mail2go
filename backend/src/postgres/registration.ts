import { terms, tt } from "../../../frontend/src/lib/organization";
import { createHash, randomBytes } from "node:crypto";
import { config, enrolmentAllowed, enrolmentLimited } from "../config";
import type { InstitutionalIdentity, PendingStore } from "../sso";
import type { GoogleVerifiedIdentity } from "../google-auth";
import { hashLocalPassword, requestAccountLink } from "./account-links";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { ACCOUNT_LINK_KEY_PREFIX } from "./outbox";
import { PASSKEY_ONLY_HASH, sendPasskeySetupLink } from "./identity";
import { provisionFromRegistry } from "./otp";

/**
 * Verified open registration for the PostgreSQL runtime.
 *
 * Students: an account is created only for an email address that was PROVEN — either asserted by
 * the pinned institutional identity provider (OIDC, tenant-checked) or by a single-use link sent to
 * that mailbox — and that matches the operator-configured student-address rule. The student number
 * is the rule's capture group, never typed by the student. This proves control of a university
 * student mailbox; it does NOT prove current enrolment (recorded as such in eligibility_records).
 *
 * Staff: a verified identity can only REQUEST access. Profiles, centre memberships and permission
 * grants are created solely by an administrator who already holds admin.staff.manage for that centre,
 * and an administrator can grant only permissions they hold themselves.
 */

export class RegistrationError extends Error {
  constructor(readonly code: "NOT_ELIGIBLE" | "CONFLICT" | "DISABLED" | "PENDING" | "INVALID_TOKEN" | "NOT_FOUND" | "FORBIDDEN" | "VALIDATION" | "NOT_CONFIGURED", message: string, readonly refusal?: { action: string; entityId: string | null; metadata: Record<string, unknown> }) { super(message); }
}

/** Runs a transaction; a refusal's audit event is written after the rollback so it survives. */
async function withRefusalAudit<T>(db: PostgresConnection, work: (tx: PostgresTransactionContext) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(work);
  } catch (error) {
    if (error instanceof RegistrationError && error.refusal) await db.transaction((tx) => audit(tx, null, error.refusal!.action, error.refusal!.entityId, error.refusal!.metadata));
    throw error;
  }
}

const sha256 = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const VERIFY_TTL_MS = 30 * 60_000;
/** Permissions an administrator may hand out at approval time (and only if they hold them). */
export const GRANTABLE_STAFF_PERMISSIONS = ["audit.view", "admin.storage.manage", "admin.identity.manage", "admin.staff.manage"] as const;
export const STAFF_ROLES = ["counter_staff", "supervisor"] as const;

async function audit(tx: PostgresTransactionContext, actorId: string | null, action: string, entityId: string | null, metadata: Record<string, unknown> = {}, centreId: string | null = null) {
  await tx.query(`INSERT INTO audit_events (id,actor_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,$2,$3,$4,'identity',$5,$6::jsonb,$7)`, [id("audit"), actorId, centreId, action, entityId, JSON.stringify(metadata), sha256(`${id("event")}:${action}`)]);
}

/** Student number from a proven address, or null if it isn't a student address under the configured rule. */
export function studentNumberFor(email: string): string | null {
  const m = config.registration.studentEmailPattern?.exec(email.trim());
  return m && m[0].length === email.trim().length && m[1] ? m[1].toUpperCase() : null;
}

export function pgPendingStore(db: PostgresConnection): PendingStore {
  return {
    async savePending(stateHash, p) {
      await db.query(`DELETE FROM oidc_pending_logins WHERE created_at < now() - interval '1 hour'`);
      await db.query(`INSERT INTO oidc_pending_logins (state_hash,nonce,verifier,next_path) VALUES ($1,$2,$3,$4)`, [stateHash, p.nonce, p.verifier, p.next]);
    },
    async takePending(stateHash) {
      const r = await db.query<{ nonce: string; verifier: string; next_path: string; created_at: Date }>(`DELETE FROM oidc_pending_logins WHERE state_hash=$1 RETURNING nonce,verifier,next_path,created_at`, [stateHash]);
      const row = r.rows[0];
      return row ? { nonce: row.nonce, verifier: row.verifier, next: row.next_path, createdAt: new Date(row.created_at).getTime() } : null;
    },
  };
}

export type SsoOutcome =
  | { kind: "session"; accountId: string; userId: string; role: "student" | "staff"; onboarding: boolean; created: boolean; needsCentre?: boolean }
  | { kind: "access_requested" };

async function universityOrFail(tx: PostgresTransactionContext) {
  const uni = config.registration.universityId;
  if (!uni || !(await tx.query(`SELECT 1 FROM universities WHERE id=$1`, [uni])).rows[0]) throw new RegistrationError("NOT_CONFIGURED", "Registration isn't available right now.");
  return uni;
}

async function sessionTarget(tx: PostgresTransactionContext, userId: string, created: boolean): Promise<SsoOutcome> {
  const acct = (await tx.query<{ id: string; disabled: boolean; status: string; student: boolean; onboarded: boolean; staff: boolean }>(
    `SELECT la.id,la.disabled,u.status,(sp.user_id IS NOT NULL) AS student,(sp.onboarded_at IS NOT NULL OR EXISTS (SELECT 1 FROM campus_memberships cm WHERE cm.user_id=u.id AND (cm.valid_until IS NULL OR cm.valid_until>now()))) AS onboarded,(st.user_id IS NOT NULL) AS staff
       FROM users u JOIN legacy_auth_accounts la ON la.subject_id=u.id LEFT JOIN student_profiles sp ON sp.user_id=u.id LEFT JOIN staff_profiles st ON st.user_id=u.id WHERE u.id=$1`, [userId])).rows[0];
  if (!acct) {
    const pending = (await tx.query(`SELECT 1 FROM staff_access_requests WHERE user_id=$1 AND status='pending'`, [userId])).rows[0];
    if (pending) return { kind: "access_requested" };
    throw new RegistrationError("NOT_ELIGIBLE", terms("Your account doesn't have Mail2Go access. Contact your parcel centre."));
  }
  if (acct.disabled || acct.status !== "active") throw new RegistrationError("DISABLED", terms("Your Mail2Go access has been deactivated. Contact your parcel centre."));
  // Registry identities (migration 0012): a withdrawn record never signs in; active staff may still need a centre.
  const registry = (await tx.query<{ status: string; identity_type: string }>(`SELECT status,identity_type FROM eligible_identities WHERE user_id=$1`, [userId])).rows[0];
  if (registry && registry.status !== "active") throw new RegistrationError("DISABLED", terms("Your Mail2Go access has been deactivated. Contact your parcel centre."));
  if (registry?.identity_type === "staff" && !acct.student && !acct.staff) return { kind: "session", accountId: acct.id, userId, role: "staff", onboarding: false, created, needsCentre: true };
  if (!acct.student && !acct.staff) throw new RegistrationError("NOT_ELIGIBLE", terms("Your account doesn't have Mail2Go access. Contact your parcel centre."));
  return { kind: "session", accountId: acct.id, userId, role: acct.student ? "student" : "staff", onboarding: acct.student && !acct.onboarded, created };
}

/**
 * Resolves a VERIFIED institutional identity. Accounts are keyed by issuer + subject; the email is
 * consulted only when no link exists yet, and only when the tenant pin is configured.
 */
/**
 * Registry mode (UNIMAIL_OTP_ENABLED): an institutional sign-in creates or finds an account only for an
 * ACTIVE eligibility record with exactly this address (and of the expected kind, when the provider tells
 * us). An existing, not-yet-linked account still needs the emailed confirmation (no email-only takeover).
 */
async function registryIdentity(tx: PostgresTransactionContext, email: string, kind: "student" | "staff" | null, provider: { issuer: string; subject: string; tenantId?: string | null }, source: string, displayName: string | null): Promise<SsoOutcome | { kind: "link_needed"; userId: string; displayName: string | null }> {
  const universityId = await universityOrFail(tx);
  const row = (await tx.query<{ id: string; university_id: string; identity_type: "student" | "staff"; identity_number: string; email: string; campus_id: string | null; user_id: string | null }>(
    `SELECT id,university_id,identity_type,identity_number,email::text AS email,campus_id,user_id FROM eligible_identities WHERE university_id=$1 AND email=$2 AND status='active' FOR UPDATE`, [universityId, email])).rows[0];
  const refuse = (reason: string) => new RegistrationError("NOT_ELIGIBLE", terms("This account isn't eligible for Mail2Go. Use your registered email address, or contact your parcel centre."), { action: "auth.registration_refused", entityId: null, metadata: { reason, source } });
  if (!row) throw refuse("not_in_registry");
  if (kind && row.identity_type !== kind) throw refuse("identity_type_mismatch");
  const existing = (await tx.query<{ id: string; display_name: string | null }>(`SELECT id,display_name FROM users WHERE email=$1`, [email])).rows[0];
  if (existing) return { kind: "link_needed", userId: existing.id, displayName: existing.display_name };
  const target = await provisionFromRegistry(tx, row, source);
  if (!target) throw new RegistrationError("CONFLICT", "This account can't be set up automatically. Contact your parcel centre.");
  if (displayName) await tx.query(`UPDATE users SET display_name=COALESCE(display_name,$2) WHERE id=$1`, [target.userId, displayName.slice(0, 120)]);
  await tx.query(`INSERT INTO identity_provider_accounts (id,user_id,issuer,subject,tenant_id,email,last_login_at) VALUES ($1,$2,$3,$4,$5,$6,now())`, [id("idp"), target.userId, provider.issuer, provider.subject, provider.tenantId ?? null, email]);
  await audit(tx, target.userId, "auth.identity_linked", target.userId, { issuer: provider.issuer, source });
  return { kind: "session", accountId: target.accountId, userId: target.userId, role: target.role, onboarding: target.onboarding, created: true, needsCentre: target.needsCentre };
}

export async function resolveSsoIdentity(db: PostgresConnection, identity: InstitutionalIdentity): Promise<SsoOutcome> {
  return withRefusalAudit(db, async (tx) => {
    const linked = (await tx.query<{ user_id: string }>(`SELECT user_id FROM identity_provider_accounts WHERE issuer=$1 AND subject=$2 FOR UPDATE`, [identity.issuer, identity.subject])).rows[0];
    if (linked) {
      await tx.query(`UPDATE identity_provider_accounts SET last_login_at=now(), email=COALESCE($3,email), tenant_id=COALESCE($4,tenant_id) WHERE issuer=$1 AND subject=$2`, [identity.issuer, identity.subject, (identity.email ?? identity.username)?.toLowerCase() ?? null, identity.tenantId ?? null]);
      return sessionTarget(tx, linked.user_id, false);
    }
    // First sign-in. Without a pinned directory an email claim proves nothing about the institution.
    if (!config.oidc.tenantId || !identity.tenantId) throw new RegistrationError("NOT_ELIGIBLE", terms("Your university account isn't registered with Mail2Go. Contact your parcel centre."));
    const email = (identity.email ?? identity.username ?? "").trim().toLowerCase();
    if (!email.includes("@")) throw new RegistrationError("NOT_ELIGIBLE", terms("Your university account didn't share an email address."));
    if (config.otp.enabled) {
      const r = await registryIdentity(tx, email, null, identity, "entra_oidc", identity.name ?? null);
      // Never merged by email alone: the account holder signs in by email code instead.
      if (r.kind === "link_needed") throw new RegistrationError("CONFLICT", terms("An account already exists for this email. Sign in with a code sent to your university email instead."), { action: "auth.identity_link_refused", entityId: r.userId, metadata: { reason: "registry_existing_account_unlinked", issuer: identity.issuer } });
      return r;
    }
    const universityId = await universityOrFail(tx);
    const link = async (userId: string) => {
      await tx.query(`INSERT INTO identity_provider_accounts (id,user_id,issuer,subject,tenant_id,email,last_login_at) VALUES ($1,$2,$3,$4,$5,$6,now())`, [id("idp"), userId, identity.issuer, identity.subject, identity.tenantId, email]);
      await audit(tx, userId, "auth.identity_linked", userId, { issuer: identity.issuer, tenantId: identity.tenantId });
    };

    const existing = (await tx.query<{ id: string; other_link: boolean; cross_provider_count: number }>(`SELECT u.id,EXISTS (SELECT 1 FROM identity_provider_accounts i WHERE i.user_id=u.id AND i.issuer=$2) AS other_link,(SELECT count(*)::int FROM identity_provider_accounts i WHERE i.user_id=u.id AND i.issuer<>$2) AS cross_provider_count FROM users u WHERE u.email=$1 FOR UPDATE`, [email, identity.issuer])).rows[0];
    if (existing) {
      // The same mailbox already belongs to a record. A different directory subject claiming it is refused (takeover guard).
      if (existing.other_link) throw new RegistrationError("CONFLICT", terms("This university account can't be linked. Contact your parcel centre."), { action: "auth.identity_link_refused", entityId: existing.id, metadata: { reason: "address_linked_to_other_subject", issuer: identity.issuer } });
      // Requirement 8: Never automatically merge accounts across providers using matching email addresses alone.
      if (existing.cross_provider_count > 0) throw new RegistrationError("CONFLICT", "An account already exists for this email with another sign-in method. Automatic merging across providers is disabled. Please link your account securely.", { action: "auth.cross_provider_merge_refused", entityId: existing.id, metadata: { reason: "cross_provider_merge_prevented", email, newIssuer: identity.issuer } });
      await link(existing.id);
      return sessionTarget(tx, existing.id, false);
    }

    const studentNumber = studentNumberFor(email);
    if (studentNumber && config.registration.ssoEnabled) {
      if ((await tx.query(`SELECT 1 FROM student_profiles WHERE student_number=$1`, [studentNumber])).rows[0]) {
        throw new RegistrationError("CONFLICT", terms("A Mail2Go account already exists for this student number. Contact your parcel centre."), { action: "auth.registration_refused", entityId: null, metadata: { reason: "student_number_in_use" } });
      }
      const userId = id("usr");
      await tx.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')`, [userId, email, identity.name?.slice(0, 120) ?? null]);
      await tx.query(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ($1,$2,'!sso-only','student',$3,false)`, [id("acct"), email, userId]);
      await tx.query(`INSERT INTO student_profiles (user_id,student_number,current_status,identity_source) VALUES ($1,$2,'identity_verified','entra_oidc')`, [userId, studentNumber]);
      await link(userId);
      await audit(tx, userId, "auth.student_registered", userId, { source: "entra_oidc", universityId });
      return sessionTarget(tx, userId, true);
    }

    if (config.registration.staffEmailPattern?.test(email) && !studentNumber) {
      const userId = id("usr");
      await tx.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')`, [userId, email, identity.name?.slice(0, 120) ?? null]);
      await link(userId);
      await tx.query(`INSERT INTO staff_access_requests (id,user_id,university_id,status) VALUES ($1,$2,$3,'pending')`, [id("sar"), userId, universityId]);
      await audit(tx, userId, "staff.access_requested", userId, { source: "entra_oidc" });
      return { kind: "access_requested" };
    }
    throw new RegistrationError("NOT_ELIGIBLE", terms("This account isn't eligible for Mail2Go. Students must use their university student account."));
  });
}

/**
 * Resolves a VERIFIED Google Workspace identity (student or staff domain, checked in google-auth.ts).
 * Keyed strictly by Google's issuer + subject. Outcomes:
 * - already linked → session (or pending / deactivated, as for any account);
 * - new student address → student account created, student number from the verified address;
 * - new staff address → user + pending staff access request only, never a session or permission;
 * - address already belongs to an account → NOT linked automatically: the verified identity is
 *   stored with a single-use token emailed to that account, and linking happens only when it is used.
 */
export async function resolveGoogleIdentity(db: PostgresConnection, identity: GoogleVerifiedIdentity): Promise<SsoOutcome | { kind: "link_pending" }> {
  return withRefusalAudit(db, async (tx) => {
    const linked = (await tx.query<{ user_id: string }>(`SELECT user_id FROM identity_provider_accounts WHERE issuer=$1 AND subject=$2 FOR UPDATE`, [identity.issuer, identity.subject])).rows[0];
    if (linked) {
      await tx.query(`UPDATE identity_provider_accounts SET last_login_at=now(), email=$3 WHERE issuer=$1 AND subject=$2`, [identity.issuer, identity.subject, identity.email]);
      return sessionTarget(tx, linked.user_id, false);
    }
    const email = identity.email.trim().toLowerCase();
    if (config.demoMode) {
      // Demo Google sign-in is deliberately existing-account-only. The verifier has already
      // required an exact demo allow-list entry; Gmail ownership never creates a new account or
      // grants staff access by itself.
      const existing = (await tx.query<{ id: string; student: boolean; staff: boolean }>(
        `SELECT u.id, (sp.user_id IS NOT NULL) AS student, (st.user_id IS NOT NULL) AS staff
           FROM users u LEFT JOIN student_profiles sp ON sp.user_id=u.id
           LEFT JOIN staff_profiles st ON st.user_id=u.id
          WHERE lower(u.email)=lower($1) AND u.status='active' FOR UPDATE`, [email])).rows[0];
      if (!existing) throw new RegistrationError("NOT_ELIGIBLE", "This approved demo account has not been provisioned.", { action: "auth.registration_refused", entityId: null, metadata: { reason: "demo_account_missing", source: "google_demo" } });
      if ((identity.kind === "student" && !existing.student) || (identity.kind === "staff" && !existing.staff)) {
        throw new RegistrationError("FORBIDDEN", "This demo account cannot sign in with that role.", { action: "auth.registration_refused", entityId: existing.id, metadata: { reason: "demo_role_mismatch", source: "google_demo" } });
      }
      const other = (await tx.query<{ user_id: string }>(`SELECT user_id FROM identity_provider_accounts WHERE issuer=$1 AND subject=$2`, [identity.issuer, identity.subject])).rows[0];
      if (other && other.user_id !== existing.id) throw new RegistrationError("CONFLICT", "This Google account is already linked to another demo account.", { action: "auth.identity_link_refused", entityId: existing.id, metadata: { reason: "google_identity_linked_elsewhere", source: "google_demo" } });
      if (!other) await tx.query(`INSERT INTO identity_provider_accounts (id,user_id,issuer,subject,email,last_login_at) VALUES ($1,$2,$3,$4,$5,now())`, [id("idp"), existing.id, identity.issuer, identity.subject, email]);
      return sessionTarget(tx, existing.id, false);
    }
    if (config.otp.enabled) {
      const r = await registryIdentity(tx, email, identity.kind, identity, "google_workspace", identity.name ?? null);
      if (r.kind !== "link_needed") return r;
      // Linking Google to an existing account is confirmed through the mailbox, never automatic.
      if ((await tx.query(`SELECT 1 FROM identity_provider_accounts WHERE user_id=$1 AND issuer=$2`, [r.userId, identity.issuer])).rows[0]) throw new RegistrationError("CONFLICT", terms("This Google account can't be used for this Mail2Go account. Contact your parcel centre."), { action: "auth.identity_link_refused", entityId: r.userId, metadata: { reason: "account_linked_to_other_google_subject", issuer: identity.issuer } });
      await queueGoogleLinkConfirmation(tx, r.userId, email, r.displayName, identity);
      return { kind: "link_pending" as const };
    }
    if (identity.kind === "student" && !enrolmentAllowed(email)) {
      throw new RegistrationError("NOT_ELIGIBLE", terms("This student account is not part of the current Mail2Go pilot."), { action: "auth.registration_refused", entityId: null, metadata: { reason: "pilot_email_not_allowed", source: "google_workspace" } });
    }
    if (identity.kind === "staff" && enrolmentLimited()) {
      throw new RegistrationError("NOT_ELIGIBLE", terms("Staff sign-in is not available during the student pilot."), { action: "auth.registration_refused", entityId: null, metadata: { reason: "student_only_pilot", source: "google_workspace" } });
    }
    const universityId = await universityOrFail(tx);

    const existing = (await tx.query<{ id: string; display_name: string | null; google_link: boolean }>(
      `SELECT u.id,u.display_name,EXISTS (SELECT 1 FROM identity_provider_accounts i WHERE i.user_id=u.id AND i.issuer=$2) AS google_link FROM users u WHERE u.email=$1 FOR UPDATE`, [email, identity.issuer])).rows[0];
    if (existing) {
      // A different Google subject already owns this account: never re-point it (takeover guard).
      if (existing.google_link) throw new RegistrationError("CONFLICT", terms("This Google account can't be used for this Mail2Go account. Contact your parcel centre."), { action: "auth.identity_link_refused", entityId: existing.id, metadata: { reason: "account_linked_to_other_google_subject", issuer: identity.issuer } });
      await queueGoogleLinkConfirmation(tx, existing.id, email, existing.display_name, identity);
      return { kind: "link_pending" as const };
    }

    if (identity.kind === "student") {
      const studentNumber = identity.studentNumber!;
      if ((await tx.query(`SELECT 1 FROM student_profiles WHERE student_number=$1`, [studentNumber])).rows[0]) {
        throw new RegistrationError("CONFLICT", terms("A Mail2Go account already exists for this student number. Contact your parcel centre."), { action: "auth.registration_refused", entityId: null, metadata: { reason: "student_number_in_use", source: "google_workspace" } });
      }
      const userId = id("usr");
      await tx.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')`, [userId, email, identity.name?.slice(0, 120) ?? null]);
      await tx.query(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ($1,$2,'!sso-only','student',$3,false)`, [id("acct"), email, userId]);
      await tx.query(`INSERT INTO student_profiles (user_id,student_number,current_status,identity_source) VALUES ($1,$2,'identity_verified','google_workspace')`, [userId, studentNumber]);
      await tx.query(`INSERT INTO identity_provider_accounts (id,user_id,issuer,subject,email,last_login_at) VALUES ($1,$2,$3,$4,$5,now())`, [id("idp"), userId, identity.issuer, identity.subject, email]);
      await audit(tx, userId, "auth.student_registered", userId, { source: "google_workspace", universityId });
      return sessionTarget(tx, userId, true);
    }

    // Staff domain: the identity may only ask. Profiles, memberships and grants come from an administrator.
    const userId = id("usr");
    await tx.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')`, [userId, email, identity.name?.slice(0, 120) ?? null]);
    await tx.query(`INSERT INTO identity_provider_accounts (id,user_id,issuer,subject,email,last_login_at) VALUES ($1,$2,$3,$4,$5,now())`, [id("idp"), userId, identity.issuer, identity.subject, email]);
    await tx.query(`INSERT INTO staff_access_requests (id,user_id,university_id,status) VALUES ($1,$2,$3,'pending')`, [id("sar"), userId, universityId]);
    await audit(tx, userId, "staff.access_requested", userId, { source: "google_workspace" });
    return { kind: "access_requested" as const };
  });
}

/** Stores the verified Google identity with a single-use token and emails the link to the account's address. */
async function queueGoogleLinkConfirmation(tx: PostgresTransactionContext, userId: string, email: string, name: string | null, identity: { issuer: string; subject: string }) {
  const token = randomBytes(32).toString("base64url");
  const vid = id("ev");
  await tx.query(`UPDATE email_verifications SET used_at=now() WHERE email=$1 AND purpose='google_link' AND used_at IS NULL`, [email]);
  await tx.query(`UPDATE email_outbox SET status='cancelled',body='[superseded]' WHERE idempotency_key LIKE $1 AND status IN ('pending','failed')`, [`${ACCOUNT_LINK_KEY_PREFIX}google-link-${userId}:%`]);
  await tx.query(`INSERT INTO email_verifications (id,email,purpose,token_hash,expires_at,link_issuer,link_subject) VALUES ($1,$2,'google_link',$3,$4,$5,$6)`, [vid, email, sha256(token), new Date(Date.now() + VERIFY_TTL_MS), identity.issuer, identity.subject]);
  const url = `${config.webUrl}/link-google?token=${encodeURIComponent(token)}`;
  const body = tt`Hello ${name || "there"},\n\nSomeone signed in to Mail2Go with the Google account for this address. You already have a Mail2Go account, so we won't connect the two unless you confirm.\n\nTo use Google sign-in for your existing account (your parcels and history stay as they are), open this link within 30 minutes:\n\n${url}\n\nIf this wasn't you, ignore this email and nothing changes.\n\nThank you,\nMail2Go Parcel Services`;
  // Same scrubbing as other account links: the raw link leaves the outbox once sent, failed or superseded.
  await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,NULL,$2,'Mail2Go — Confirm Google sign-in for your account',$3,'pending',0,now(),$4,now())`, [id("outbox"), email, body, `${ACCOUNT_LINK_KEY_PREFIX}google-link-${userId}:${vid}`]);
  await audit(tx, userId, "auth.google_link_requested", userId, { issuer: identity.issuer });
}

export async function requestGoogleAccountLink(db: PostgresConnection, rawEmail: string, identity: { issuer: string; subject: string }) {
  const email = rawEmail.trim().toLowerCase();
  if (!enrolmentAllowed(email)) return;
  const user = (await db.query<{ id: string; display_name: string | null }>(`SELECT id,display_name FROM users WHERE email=$1 AND status='active'`, [email])).rows[0];
  if (!user) return;
  await db.transaction((tx) => queueGoogleLinkConfirmation(tx, user.id, email, user.display_name, identity));
}

/** Uses a Google link token: links exactly the identity stored with it, in one transaction, then signs in. */
export async function confirmGoogleAccountLink(db: PostgresConnection, token: string): Promise<SsoOutcome> {
  return withRefusalAudit(db, async (tx) => {
    const v = (await tx.query<{ email: string; link_issuer: string; link_subject: string }>(`UPDATE email_verifications SET used_at=now() WHERE token_hash=$1 AND purpose='google_link' AND used_at IS NULL AND expires_at>now() RETURNING email,link_issuer,link_subject`, [sha256(token)])).rows[0];
    if (!v) throw new RegistrationError("INVALID_TOKEN", "This link is invalid or has expired. Sign in with Google again to get a new one.");
    const user = (await tx.query<{ id: string }>(`SELECT id FROM users WHERE email=$1 AND status='active' FOR UPDATE`, [v.email])).rows[0];
    if (!user) throw new RegistrationError("NOT_FOUND", "This account is no longer active. Contact your parcel centre.");
    if (!config.otp.enabled && !enrolmentAllowed(v.email)) throw new RegistrationError("FORBIDDEN", terms("This Google account is not part of the current Mail2Go pilot."), { action: "auth.identity_link_refused", entityId: user.id, metadata: { reason: "pilot_email_not_allowed" } });
    const other = (await tx.query<{ user_id: string }>(`SELECT user_id FROM identity_provider_accounts WHERE issuer=$1 AND subject=$2`, [v.link_issuer, v.link_subject])).rows[0];
    if (other && other.user_id !== user.id) throw new RegistrationError("CONFLICT", terms("This Google account is already used by another Mail2Go account."), { action: "auth.identity_link_refused", entityId: user.id, metadata: { reason: "google_identity_linked_elsewhere" } });
    if ((await tx.query(`SELECT 1 FROM identity_provider_accounts WHERE user_id=$1 AND issuer=$2 AND subject<>$3`, [user.id, v.link_issuer, v.link_subject])).rows[0]) throw new RegistrationError("CONFLICT", "This account already uses a different Google account.", { action: "auth.identity_link_refused", entityId: user.id, metadata: { reason: "account_linked_to_other_google_subject" } });
    if (!other) await tx.query(`INSERT INTO identity_provider_accounts (id,user_id,issuer,subject,email,last_login_at) VALUES ($1,$2,$3,$4,$5,now())`, [id("idp"), user.id, v.link_issuer, v.link_subject, v.email]);
    await audit(tx, user.id, "auth.google_identity_linked", user.id, { issuer: v.link_issuer, linkedBy: "email_confirmation" });
    if (config.otp.enabled) {
      // Registry mode: the account must still match an active record; it is linked to it here.
      const row = (await tx.query<{ id: string; university_id: string; identity_type: "student" | "staff"; identity_number: string; email: string; campus_id: string | null; user_id: string | null }>(
        `SELECT id,university_id,identity_type,identity_number,email::text AS email,campus_id,user_id FROM eligible_identities WHERE university_id=$1 AND email=$2 AND status='active' FOR UPDATE`, [config.registration.universityId ?? "", v.email])).rows[0];
      const target = row && (!row.user_id || row.user_id === user.id) ? await provisionFromRegistry(tx, row, "google_workspace") : null;
      if (!target) throw new RegistrationError("NOT_ELIGIBLE", terms("This account isn't eligible for Mail2Go. Contact your parcel centre."), { action: "auth.identity_link_refused", entityId: user.id, metadata: { reason: "not_in_registry" } });
      return { kind: "session", accountId: target.accountId, userId: target.userId, role: target.role, onboarding: target.onboarding, created: false, needsCentre: target.needsCentre };
    }
    return sessionTarget(tx, user.id, false);
  });
}

/**
 * Securely links a verified Google Workspace identity to an existing student user,
 * preserving all existing parcel records, history, and profile data (Requirement 9).
 */
export async function linkGoogleIdentityToUser(db: PostgresConnection, userId: string, googleIdentity: { issuer: string; subject: string; email: string }, actorId: string | null = null, operatorNote?: string) {
  return db.transaction(async (tx) => {
    const user = (await tx.query<{ id: string; email: string; status: string; student: boolean; staff: boolean }>(
      `SELECT u.id, u.email, u.status, (sp.user_id IS NOT NULL) AS student, EXISTS (SELECT 1 FROM staff_profiles st WHERE st.user_id=u.id) AS staff
       FROM users u LEFT JOIN student_profiles sp ON sp.user_id=u.id
       WHERE u.id=$1 FOR UPDATE OF u`,
      [userId]
    )).rows[0];
    if (!user || user.status !== "active") throw new RegistrationError("NOT_FOUND", "User account not found or inactive.");
    if (!user.student && !user.staff) throw new RegistrationError("FORBIDDEN", terms("Only student or staff accounts can be linked to Google Workspace."));
    if (enrolmentLimited() && (!user.student || !enrolmentAllowed(googleIdentity.email))) {
      throw new RegistrationError("FORBIDDEN", terms("Google linking is restricted to the approved student pilot address."), { action: "auth.identity_link_refused", entityId: userId, metadata: { reason: "pilot_email_not_allowed" } });
    }

    const existingLink = (await tx.query<{ user_id: string }>(
      `SELECT user_id FROM identity_provider_accounts WHERE issuer=$1 AND subject=$2`,
      [googleIdentity.issuer, googleIdentity.subject]
    )).rows[0];
    if (existingLink && existingLink.user_id !== userId) {
      throw new RegistrationError("CONFLICT", "This Google account is already linked to another user.", {
        action: "auth.identity_link_refused",
        entityId: userId,
        metadata: { reason: "google_identity_already_linked", issuer: googleIdentity.issuer },
      });
    }

    await tx.query(
      `INSERT INTO identity_provider_accounts (id,user_id,issuer,subject,email,last_login_at)
       VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (issuer,subject) DO UPDATE SET user_id=EXCLUDED.user_id, last_login_at=now()`,
      [id("idp"), userId, googleIdentity.issuer, googleIdentity.subject, googleIdentity.email.toLowerCase()]
    );

    await audit(tx, actorId, "auth.google_identity_linked", userId, {
      issuer: googleIdentity.issuer,
      linkedBy: actorId ? "administrator" : operatorNote ? "operator_cli" : "self_service",
      ...(operatorNote ? { operator: operatorNote } : {}),
    });
  });
}

// ---------------------------------------------------------------- onboarding

export async function onboardingState(db: PostgresConnection, userId: string) {
  const row = (await db.query<{ email: string; display_name: string | null; student_number: string; campus_id: string | null; onboarded_at: Date | null; identity_source: string | null }>(
    `SELECT u.email,u.display_name,sp.student_number,sp.campus_id,sp.onboarded_at,sp.identity_source FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=$1`, [userId])).rows[0];
  if (!row) throw new RegistrationError("NOT_FOUND", terms("Student profile not found."));
  const campuses = (await db.query<{ id: string; name: string }>(`SELECT c.id,c.name FROM campuses c WHERE c.university_id=$1 AND EXISTS (SELECT 1 FROM collection_centres cc WHERE cc.campus_id=c.id AND cc.active) ORDER BY c.name`, [config.registration.universityId ?? ""])).rows;
  return { email: row.email, displayName: row.display_name ?? "", studentNumber: row.student_number, campusId: row.campus_id, onboarded: !!row.onboarded_at, identitySource: row.identity_source, campuses };
}

export async function joinCampus(tx: PostgresTransactionContext, userId: string, campusId: string, source: string) {
  const ok = (await tx.query(`SELECT 1 FROM campuses WHERE id=$1 AND university_id=$2`, [campusId, config.registration.universityId ?? ""])).rows[0];
  if (!ok) throw new RegistrationError("VALIDATION", terms("Choose your campus from the list."));
  await tx.query(`UPDATE campus_memberships SET valid_until=now() WHERE user_id=$1 AND campus_id<>$2 AND (valid_until IS NULL OR valid_until>now())`, [userId, campusId]);
  if (!(await tx.query(`SELECT 1 FROM campus_memberships WHERE user_id=$1 AND campus_id=$2 AND (valid_until IS NULL OR valid_until>now())`, [userId, campusId])).rows[0]) {
    await tx.query(`INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,$2,now())`, [userId, campusId]);
  }
  // Mailbox/directory ownership only: enrolment itself is not verified and is never claimed to be.
  await tx.query(`INSERT INTO eligibility_records (id,student_user_id,campus_id,source,status,valid_from,checked_at) VALUES ($1,$2,$3,$4,'identity_verified_enrolment_unverified',now(),now())`, [id("elig"), userId, campusId, source]);
}

const displayNameOk = (v: string) => v.trim().length >= 2 && v.trim().length <= 80 && !/[<>\u0000-\u001f]/.test(v);

export async function completeOnboarding(db: PostgresConnection, userId: string, input: { displayName: string; campusId: string }) {
  if (!displayNameOk(input.displayName)) throw new RegistrationError("VALIDATION", "Enter your name (2–80 characters).");
  await db.transaction(async (tx) => {
    const profile = (await tx.query<{ identity_source: string | null }>(`SELECT identity_source FROM student_profiles WHERE user_id=$1 FOR UPDATE`, [userId])).rows[0];
    if (!profile) throw new RegistrationError("NOT_FOUND", terms("Student profile not found."));
    await tx.query(`UPDATE users SET display_name=$2,updated_at=now() WHERE id=$1`, [userId, input.displayName.trim()]);
    await joinCampus(tx, userId, input.campusId, profile.identity_source ?? "provisioned");
    await tx.query(`UPDATE student_profiles SET campus_id=$2,onboarded_at=COALESCE(onboarded_at,now()) WHERE user_id=$1`, [userId, input.campusId]);
    await audit(tx, userId, "student.onboarding_completed", userId, { campusId: input.campusId });
  });
}

// ---------------------------------------------------------------- mailbox registration

export async function requestStudentRegistration(db: PostgresConnection, rawEmail: string): Promise<"invalid_address" | "accepted"> {
  const email = rawEmail.trim().toLowerCase();
  if (!config.registration.mailboxEnabled || !config.registration.universityId) throw new RegistrationError("NOT_CONFIGURED", "Self-registration isn't available right now.");
  if (!studentNumberFor(email)) return "invalid_address";
  const exists = (await db.query(`SELECT 1 FROM users WHERE email=$1`, [email])).rows[0];
  // Existing address: send the ordinary sign-in/reset email instead, so the reply never reveals it.
  if (exists) { await requestAccountLink(db, email); return "accepted"; }
  const token = randomBytes(32).toString("base64url");
  await db.transaction(async (tx) => {
    await tx.query(`UPDATE email_verifications SET used_at=now() WHERE email=$1 AND purpose='student_registration' AND used_at IS NULL`, [email]);
    const vid = id("ev");
    await tx.query(`INSERT INTO email_verifications (id,email,purpose,token_hash,expires_at) VALUES ($1,$2,'student_registration',$3,$4)`, [vid, email, sha256(token), new Date(Date.now() + VERIFY_TTL_MS)]);
    const url = `${config.webUrl}/register/verify?token=${encodeURIComponent(token)}`;
    const body = tt`Hello,\n\nSomeone (hopefully you) asked to create a Mail2Go account for this student email address. To confirm it's you, open this link within 30 minutes:\n\n${url}\n\nYou'll then create a Mail2Go password. It is separate from your university or Outlook password — Mail2Go never asks for that.\n\nIf you didn't ask for this, ignore this email and no account will be created.\n\nThank you,\nMail2Go Parcel Services`;
    // Same scrubbing as account links: the raw link leaves the outbox once sent, failed or superseded.
    await tx.query(`UPDATE email_outbox SET status='cancelled',body='[superseded]' WHERE idempotency_key LIKE $1 AND status IN ('pending','failed')`, [`${ACCOUNT_LINK_KEY_PREFIX}registration-${sha256(email).slice(0, 16)}:%`]);
    await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,NULL,$2,$3,$4,'pending',0,now(),$5,now())`, [id("outbox"), email, terms("Mail2Go — Confirm your student email"), body, `${ACCOUNT_LINK_KEY_PREFIX}registration-${sha256(email).slice(0, 16)}:${vid}`]);
    await audit(tx, null, "auth.registration_requested", null, { source: "mailbox_verification" });
  });
  return "accepted";
}

export async function verificationPreview(db: PostgresConnection, token: string) {
  const row = (await db.query<{ email: string }>(`SELECT email FROM email_verifications WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now()`, [sha256(token)])).rows[0];
  if (!row) throw new RegistrationError("INVALID_TOKEN", "This link is invalid or has expired. Start again from Create account.");
  const campuses = (await db.query<{ id: string; name: string }>(`SELECT c.id,c.name FROM campuses c WHERE c.university_id=$1 AND EXISTS (SELECT 1 FROM collection_centres cc WHERE cc.campus_id=c.id AND cc.active) ORDER BY c.name`, [config.registration.universityId ?? ""])).rows;
  return { email: row.email, studentNumber: studentNumberFor(row.email), campuses };
}

export async function completeStudentRegistration(db: PostgresConnection, token: string, input: { password: string; displayName: string; campusId: string }) {
  if (!displayNameOk(input.displayName)) throw new RegistrationError("VALIDATION", "Enter your name (2–80 characters).");
  return withRefusalAudit(db, async (tx) => {
    const v = (await tx.query<{ email: string }>(`SELECT email FROM email_verifications WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() FOR UPDATE`, [sha256(token)])).rows[0];
    if (!v) throw new RegistrationError("INVALID_TOKEN", "This link is invalid or has expired. Start again from Create account.");
    const studentNumber = studentNumberFor(v.email);
    if (!studentNumber) throw new RegistrationError("NOT_ELIGIBLE", terms("This address isn't a student email address."));
    const lowered = input.password.trim().toLowerCase();
    if ([v.email, v.email.split("@")[0], studentNumber.toLowerCase()].includes(lowered)) throw new RegistrationError("VALIDATION", terms("Choose a password that is not your email address or student ID."));
    if ((await tx.query(`SELECT 1 FROM users WHERE email=$1 UNION ALL SELECT 1 FROM student_profiles WHERE student_number=$2`, [v.email, studentNumber])).rows[0]) {
      throw new RegistrationError("CONFLICT", terms("An account already exists for this student. Sign in or use Forgot password."), { action: "auth.registration_refused", entityId: null, metadata: { reason: "already_registered" } });
    }
    await tx.query(`UPDATE email_verifications SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL`, [sha256(token)]);
    const userId = id("usr");
    await tx.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')`, [userId, v.email, input.displayName.trim()]);
    await tx.query(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ($1,$2,$3,'student',$4,false)`, [id("acct"), v.email, hashLocalPassword(input.password), userId]);
    await tx.query(`INSERT INTO student_profiles (user_id,student_number,current_status,identity_source,campus_id,onboarded_at) VALUES ($1,$2,'identity_verified','mailbox_verification',$3,now())`, [userId, studentNumber, input.campusId]);
    await joinCampus(tx, userId, input.campusId, "mailbox_verification");
    await audit(tx, userId, "auth.student_registered", userId, { source: "mailbox_verification" });
    return { email: v.email };
  });
}

// ---------------------------------------------------------------- staff access administration

async function holds(tx: PostgresTransactionContext, userId: string, permission: string, centreId: string) {
  return !!(await tx.query(`SELECT 1 FROM permission_grants g JOIN collection_centres cc ON cc.id=$3 JOIN campuses cp ON cp.id=cc.campus_id
    WHERE g.user_id=$1 AND g.permission=$2 AND g.revoked_at IS NULL AND ((g.scope_type='centre' AND g.scope_id=cc.id) OR (g.scope_type='campus' AND g.scope_id=cp.id) OR (g.scope_type='university' AND g.scope_id=cp.university_id))`, [userId, permission, centreId])).rows[0];
}

export async function listStaffAccessRequests(db: Pick<PostgresConnection, "query">, actorId: string) {
  const r = await db.query(`SELECT r.id,r.status,r.created_at AS "createdAt",u.email,u.display_name AS name FROM staff_access_requests r JOIN users u ON u.id=r.user_id
    WHERE r.status='pending' AND EXISTS (SELECT 1 FROM permission_grants g LEFT JOIN campuses cp ON g.scope_type='campus' AND cp.id=g.scope_id LEFT JOIN collection_centres cc ON g.scope_type='centre' AND cc.id=g.scope_id LEFT JOIN campuses ccp ON ccp.id=cc.campus_id
      WHERE g.user_id=$1 AND g.permission='admin.staff.manage' AND g.revoked_at IS NULL AND r.university_id=COALESCE(CASE WHEN g.scope_type='university' THEN g.scope_id END, cp.university_id, ccp.university_id))
    ORDER BY r.created_at LIMIT 200`, [actorId]);
  return r.rows;
}

export async function decideStaffAccess(db: PostgresConnection, actorId: string, requestId: string, decision: { approve: true; centreId: string; role: (typeof STAFF_ROLES)[number]; permissions: string[] } | { approve: false; note?: string }) {
  await db.transaction(async (tx) => {
    const req = (await tx.query<{ user_id: string; email: string; university_id: string }>(`SELECT r.user_id,u.email,r.university_id FROM staff_access_requests r JOIN users u ON u.id=r.user_id WHERE r.id=$1 AND r.status='pending' FOR UPDATE OF r`, [requestId])).rows[0];
    if (!req) throw new RegistrationError("NOT_FOUND", "Request not found or already decided.");
    if (req.user_id === actorId) throw new RegistrationError("FORBIDDEN", "You can't decide your own request.");
    if (!decision.approve) {
      // Rejection is allowed for any admin.staff.manage holder in the university (listing already scoped).
      if (!(await listStaffAccessRequests(tx, actorId)).some((r) => (r as { id: string }).id === requestId)) throw new RegistrationError("FORBIDDEN", "You can't decide this request.");
      await tx.query(`UPDATE staff_access_requests SET status='rejected',decided_by=$2,decided_at=now(),decision_note=$3 WHERE id=$1`, [requestId, actorId, decision.note?.slice(0, 300) ?? null]);
      await audit(tx, actorId, "staff.access_rejected", req.user_id, {});
      return;
    }
    if (!(STAFF_ROLES as readonly string[]).includes(decision.role)) throw new RegistrationError("VALIDATION", "Choose a valid staff role.");
    if (!(await holds(tx, actorId, "admin.staff.manage", decision.centreId))) throw new RegistrationError("FORBIDDEN", "You can't approve staff for this centre.");
    for (const p of decision.permissions) {
      if (!(GRANTABLE_STAFF_PERMISSIONS as readonly string[]).includes(p)) throw new RegistrationError("VALIDATION", `Unknown permission: ${p}`);
      // No escalation: an administrator can only hand out what they hold for this centre.
      if (!(await holds(tx, actorId, p, decision.centreId))) throw new RegistrationError("FORBIDDEN", `You can't grant ${p} for this centre.`);
    }
    const centre = (await tx.query<{ campus_id: string; university_id: string }>(`SELECT cc.campus_id,cp.university_id FROM collection_centres cc JOIN campuses cp ON cp.id=cc.campus_id WHERE cc.id=$1 AND cc.active`, [decision.centreId])).rows[0];
    if (!centre) throw new RegistrationError("VALIDATION", "Choose an active collection centre.");
    // The request belongs to one university; it can only be approved into that university's centres.
    if (centre.university_id !== req.university_id) throw new RegistrationError("FORBIDDEN", terms("This centre belongs to a different university than the request."));
    if ((await tx.query(`SELECT 1 FROM student_profiles WHERE user_id=$1`, [req.user_id])).rows[0]) throw new RegistrationError("CONFLICT", terms("A student account can't be given staff access."));
    await tx.query(`INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET role=EXCLUDED.role,collection_centre_id=EXCLUDED.collection_centre_id`, [req.user_id, decision.role, decision.centreId]);
    await tx.query(`INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,$2,now())`, [req.user_id, centre.campus_id]);
    await tx.query(`INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ($1,$2,now())`, [req.user_id, decision.centreId]);
    // Mail2Go ID: staff without an institutional sign-in get a passwordless account and a passkey-setup link.
    const viaPasskey = config.id.enabled && !(await tx.query(`SELECT 1 FROM identity_provider_accounts WHERE user_id=$1`, [req.user_id])).rows[0];
    await tx.query(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ($1,$2,$4,'staff',$3,false) ON CONFLICT (email) DO UPDATE SET disabled=false`, [id("acct"), req.email, req.user_id, viaPasskey ? PASSKEY_ONLY_HASH : "!sso-only"]);
    if (viaPasskey) await sendPasskeySetupLink(tx, req.user_id);
    for (const p of decision.permissions) await tx.query(`INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ($1,$2,$3,'centre',$4,'access_request',$5) ON CONFLICT DO NOTHING`, [id("grant"), req.user_id, p, decision.centreId, actorId]);
    await tx.query(`UPDATE staff_access_requests SET status='approved',decided_by=$2,decided_at=now() WHERE id=$1`, [requestId, actorId]);
    await audit(tx, actorId, "staff.access_approved", req.user_id, { role: decision.role, permissions: decision.permissions }, decision.centreId);
  });
}

/** Immediate revocation: memberships end, grants are revoked, the account is disabled and every session dies. */
export async function revokeStaffAccess(db: PostgresConnection, actorId: string, staffUserId: string, reason: string) {
  await db.transaction(async (tx) => {
    const staff = (await tx.query<{ collection_centre_id: string }>(`SELECT collection_centre_id FROM staff_profiles WHERE user_id=$1 FOR UPDATE`, [staffUserId])).rows[0];
    if (!staff || !(await holds(tx, actorId, "admin.staff.manage", staff.collection_centre_id))) throw new RegistrationError("NOT_FOUND", "Staff member not found.");
    if (staffUserId === actorId) throw new RegistrationError("FORBIDDEN", "You can't revoke your own access.");
    await tx.query(`UPDATE centre_memberships SET valid_until=now() WHERE user_id=$1 AND (valid_until IS NULL OR valid_until>now())`, [staffUserId]);
    await tx.query(`UPDATE campus_memberships SET valid_until=now() WHERE user_id=$1 AND (valid_until IS NULL OR valid_until>now())`, [staffUserId]);
    await tx.query(`UPDATE permission_grants SET revoked_at=now(),revoked_by=$2 WHERE user_id=$1 AND revoked_at IS NULL`, [staffUserId, actorId]);
    await tx.query(`UPDATE legacy_auth_accounts SET disabled=true WHERE subject_id=$1`, [staffUserId]);
    await tx.query(`DELETE FROM legacy_auth_sessions WHERE account_id IN (SELECT id FROM legacy_auth_accounts WHERE subject_id=$1)`, [staffUserId]);
    await audit(tx, actorId, "staff.access_revoked", staffUserId, { reason: reason.slice(0, 300) }, staff.collection_centre_id);
  });
}

