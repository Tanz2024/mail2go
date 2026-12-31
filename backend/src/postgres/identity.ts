import { terms, tt } from "../../../frontend/src/lib/organization";
import { createHash, randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { config, enrolmentAllowed, enrolmentLimited } from "../config";
import { googleStudentNumber } from "../google-auth";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { ACCOUNT_LINK_KEY_PREFIX } from "./outbox";
import { joinCampus, studentNumberFor } from "./registration";
import { renderBrandedEmail } from "../email/design";

/**
 * Mail2Go ID — passwordless identity for students, staff and administrators.
 *
 * - A verified institutional mailbox starts enrolment; a passkey (WebAuthn, via SimpleWebAuthn) is
 *   then the sign-in method. No Mail2Go password is created (`!passkey-only` can never match).
 * - Mailbox proof never grants staff access: staff applications wait for an administrator.
 * - Staff/administrator recovery needs a different administrator's approval AND the mailbox, and
 *   ends with all old passkeys revoked.
 * A verified university mailbox proves control of that address, not current enrolment or employment.
 */

export class IdentityError extends Error {
  constructor(readonly code: "NOT_FOUND" | "CONFLICT" | "FORBIDDEN" | "INVALID" | "VALIDATION" | "DISABLED" | "REAUTH_REQUIRED", message: string, readonly audit?: { action: string; userId: string | null; metadata: Record<string, unknown> }) { super(message); }
}

export const PASSKEY_ONLY_HASH = "!passkey-only";
const LINK_TTL_MS = 30 * 60_000;
const SESSION_TTL_MS = config.sessionTtlMs;
const sha256 = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;

type Purpose = "id_student_enrollment" | "id_staff_application" | "id_passkey_setup" | "id_recovery";

async function audit(tx: PostgresTransactionContext, actorId: string | null, action: string, entityId: string | null, metadata: Record<string, unknown> = {}) {
  await tx.query(`INSERT INTO audit_events (id,actor_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,$2,$3,'identity',$4,$5::jsonb,$6)`, [id("audit"), actorId, action, entityId, JSON.stringify(metadata), sha256(`${id("event")}:${action}`)]);
}

/** Runs a transaction; a refusal's audit event is written after the rollback so it is kept. */
async function guarded<T>(db: PostgresConnection, work: (tx: PostgresTransactionContext) => Promise<T>): Promise<T> {
  try { return await db.transaction(work); } catch (error) {
    if (error instanceof IdentityError && error.audit) { const a = error.audit; await db.transaction((tx) => audit(tx, a.userId, a.action, a.userId, a.metadata)); }
    throw error;
  }
}

// ---------------------------------------------------------------- address rules

/** Student number for an address under the configured rule (operator rule first, Google rule as default). */
export function idStudentNumber(email: string) { return studentNumberFor(email) ?? googleStudentNumber(email); }
export function isStudentPilotAllowed(email: string) {
  return enrolmentAllowed(email);
}
export function isStaffAddress(email: string) {
  const e = email.trim().toLowerCase();
  return config.registration.staffEmailPattern ? config.registration.staffEmailPattern.test(e) : e.endsWith(`@${config.google.staffDomain}`);
}
const STAFF_NUMBER = /^[A-Za-z0-9-]{3,20}$/;

// ---------------------------------------------------------------- email (outbox, scrubbed after delivery)

function brandedHtml(subject: string, body: string, actionUrl?: string) {
  return renderBrandedEmail({ subject, body, action: actionUrl ? { label: terms("Open Mail2Go"), url: actionUrl } : undefined });
}

async function queueEmail(tx: PostgresTransactionContext, to: string, subject: string, body: string, key: string, actionUrl?: string) {
  await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,html_body,kind,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,NULL,$2,$3,$4,$5,'account','pending',0,now(),$6,now()) ON CONFLICT DO NOTHING`, [id("outbox"), to, subject, body, brandedHtml(subject, body, actionUrl), key]);
}
const sign = terms("Thank you,\nMail2Go ID — Secure Campus Parcel Access");
const notOfficial = terms("Mail2Go is an independent campus parcel service; Mail2Go ID is not your university's login.");

async function issueLink(tx: PostgresTransactionContext, purpose: Purpose, email: string, opts: { userId?: string; staffNumber?: string } = {}) {
  const token = randomBytes(32).toString("base64url");
  const vid = id("ev");
  await tx.query(`UPDATE email_verifications SET used_at=now() WHERE email=$1 AND purpose=$2 AND used_at IS NULL`, [email, purpose]);
  await tx.query(`UPDATE email_outbox SET status='cancelled',body='[superseded]' WHERE idempotency_key LIKE $1 AND status IN ('pending','failed')`, [`${ACCOUNT_LINK_KEY_PREFIX}id-${purpose}-${sha256(email).slice(0, 16)}:%`]);
  await tx.query(`INSERT INTO email_verifications (id,email,purpose,token_hash,expires_at,user_id,staff_number) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [vid, email, purpose, sha256(token), new Date(Date.now() + LINK_TTL_MS), opts.userId ?? null, opts.staffNumber ?? null]);
  const url = `${config.webUrl}/id/verify?token=${encodeURIComponent(token)}`;
  const text: Record<Purpose, [string, string]> = {
    id_student_enrollment: [terms("Mail2Go ID — Confirm your student email"), tt`Confirm this address to create your Mail2Go ID. Open this link within 30 minutes on the device you want to use, then add a passkey (Face ID, Touch ID, Windows Hello or a security key):\n\n${url}\n\nIf you didn't ask for this, ignore this email — nothing is created.`],
    id_staff_application: [terms("Mail2Go ID — Confirm your work email"), `Confirm this address to send your staff access request. Open this link within 30 minutes:\n\n${url}\n\nConfirming your email does not give access: an administrator reviews every staff request.`],
    id_passkey_setup: [terms("Mail2Go ID — Set up your passkey"), tt`Your Mail2Go access is ready. Open this link within 30 minutes on your device to add a passkey, which you'll use to sign in:\n\n${url}\n\nIf you weren't expecting this, contact your parcel centre.`],
    id_recovery: [terms("Mail2Go ID — Recover your account"), `Use this link within 30 minutes to sign in and add a new passkey:\n\n${url}\n\nAll your other sessions will be signed out. If you didn't ask to recover your account, ignore this email and tell your parcel centre.`],
  };
  const [subject, intro] = text[purpose];
  await queueEmail(tx, email, subject, `Hello,\n\n${intro}\n\n${notOfficial}\n\n${sign}`, `${ACCOUNT_LINK_KEY_PREFIX}id-${purpose}-${sha256(email).slice(0, 16)}:${vid}`, url);
}

/** Queues at most one generic new-device alert per account, browser signature and UTC day. */
export async function queueNewDeviceAlert(db: PostgresConnection, userId: string, userAgent?: string) {
  const fingerprint = sha256((userAgent ?? "unknown").slice(0, 200)).slice(0, 20);
  const day = new Date().toISOString().slice(0, 10);
  await db.transaction(async (tx) => {
    const u = (await tx.query<{ email: string; display_name: string | null }>(`SELECT email,display_name FROM users WHERE id=$1`, [userId])).rows[0];
    if (!u) return;
    const key = `id-security:new-device:${userId}:${day}:${fingerprint}`;
    const body = tt`Hello ${u.display_name || "there"},\n\nA new Mail2Go ID sign-in was completed today. If this was not you, sign in from a trusted device, review your active sessions and contact your parcel centre straight away.\n\n${sign}`;
    await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,html_body,kind,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,NULL,$2,$3,$4,$5,'account','pending',0,now(),$6,now()) ON CONFLICT DO NOTHING`, [id("outbox"), u.email, terms("Mail2Go ID — New sign-in detected"), body, brandedHtml(terms("Mail2Go ID — New sign-in detected"), body), key]);
    await audit(tx, userId, "id.new_device_alert_queued", userId, { day, fingerprint });
  });
}

async function notify(tx: PostgresTransactionContext, userId: string, subject: string, body: string) {
  const u = (await tx.query<{ email: string; display_name: string | null }>(`SELECT email,display_name FROM users WHERE id=$1`, [userId])).rows[0];
  if (u) await queueEmail(tx, u.email, subject, `Hello ${u.display_name || "there"},\n\n${body}\n\nIf this wasn't you, contact your parcel centre straight away.\n\n${sign}`, `id-notice:${id("n")}`);
}

// ---------------------------------------------------------------- enrolment

export type EnrollmentStart = "invalid_address" | "accepted";

/** Student enrolment: same reply whether or not an account exists (existing accounts get a sign-in hint). */
export async function startStudentEnrollment(db: PostgresConnection, rawEmail: string): Promise<EnrollmentStart> {
  const email = rawEmail.trim().toLowerCase();
  if (!idStudentNumber(email)) return "invalid_address";
  await db.transaction(async (tx) => {
    // Same reply as an accepted address: the pilot list names people, so it must not be readable from outside.
    if (!isStudentPilotAllowed(email)) { await audit(tx, null, "id.enrollment_refused", null, { reason: "pilot_email_not_allowed" }); return; }
    const existing = (await tx.query<{ id: string }>(`SELECT id FROM users WHERE email=$1`, [email])).rows[0];
    if (existing) {
      await notify(tx, existing.id, terms("Mail2Go ID — You already have an account"), terms("Someone asked to create a Mail2Go ID for this address, but you already have one. Sign in with your passkey, or use “Can't sign in?” on the sign-in page to recover access."));
      await audit(tx, existing.id, "id.enrollment_existing_account", existing.id);
      return;
    }
    await issueLink(tx, "id_student_enrollment", email);
    await audit(tx, null, "id.enrollment_requested", null, { kind: "student" });
  });
  return "accepted";
}

/** Staff application: mailbox proof + staff id → a pending request only. */
export async function startStaffApplication(db: PostgresConnection, rawEmail: string, staffNumber: string): Promise<EnrollmentStart> {
  const email = rawEmail.trim().toLowerCase();
  // During a limited trial, staff access is arranged by an administrator.
  if (enrolmentLimited()) return "invalid_address";
  if (!isStaffAddress(email) || idStudentNumber(email)) return "invalid_address";
  if (!STAFF_NUMBER.test(staffNumber)) throw new IdentityError("VALIDATION", "Enter your staff ID (letters, numbers and dashes).");
  await db.transaction(async (tx) => {
    const existing = (await tx.query<{ id: string }>(`SELECT id FROM users WHERE email=$1`, [email])).rows[0];
    if (existing) {
      await notify(tx, existing.id, terms("Mail2Go ID — Staff access request"), terms("Someone asked for staff access for this address, which already has a Mail2Go account. If that was you, sign in, or ask your centre administrator."));
      return;
    }
    await issueLink(tx, "id_staff_application", email, { staffNumber: staffNumber.toUpperCase() });
    await audit(tx, null, "id.enrollment_requested", null, { kind: "staff" });
  });
  return "accepted";
}

export async function previewLink(db: PostgresConnection, token: string) {
  const row = (await db.query<{ email: string; purpose: Purpose }>(`SELECT email,purpose FROM email_verifications WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() AND purpose LIKE 'id\\_%'`, [sha256(token)])).rows[0];
  if (!row) throw new IdentityError("INVALID", terms("This link is invalid or has expired. Start again from Mail2Go ID."));
  const campuses = row.purpose === "id_student_enrollment"
    ? (await db.query<{ id: string; name: string }>(`SELECT c.id,c.name FROM campuses c WHERE c.university_id=$1 AND EXISTS (SELECT 1 FROM collection_centres cc WHERE cc.campus_id=c.id AND cc.active) ORDER BY c.name`, [config.registration.universityId ?? ""])).rows
    : [];
  return { purpose: row.purpose, email: row.email, studentNumber: row.purpose === "id_student_enrollment" ? idStudentNumber(row.email) : null, campuses };
}

async function consumeLink(tx: PostgresTransactionContext, token: string, purposes: Purpose[]) {
  const row = (await tx.query<{ email: string; purpose: Purpose; user_id: string | null; staff_number: string | null }>(
    `UPDATE email_verifications SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() AND purpose=ANY($2::text[]) RETURNING email,purpose,user_id,staff_number`, [sha256(token), purposes])).rows[0];
  if (!row) throw new IdentityError("INVALID", terms("This link is invalid or has expired. Start again from Mail2Go ID."));
  return row;
}

const displayNameOk = (v: string) => v.trim().length >= 2 && v.trim().length <= 80 && !/[<>\u0000-\u001f]/.test(v);

/** Creates the student account (no password) and returns its account id for a passkey-setup session. */
export async function completeStudentEnrollment(db: PostgresConnection, token: string, input: { displayName: string; campusId: string }): Promise<{ accountId: string; userId: string }> {
  if (!displayNameOk(input.displayName)) throw new IdentityError("VALIDATION", "Enter your name (2–80 characters).");
  return guarded(db, async (tx) => {
    const link = await consumeLink(tx, token, ["id_student_enrollment"]);
    const number = idStudentNumber(link.email);
    if (!number || !isStudentPilotAllowed(link.email)) throw new IdentityError("INVALID", terms("This address isn't eligible for the current Mail2Go ID pilot."), { action: "id.enrollment_refused", userId: null, metadata: { reason: "pilot_email_not_allowed" } });
    if ((await tx.query(`SELECT 1 FROM users WHERE email=$1 UNION ALL SELECT 1 FROM student_profiles WHERE student_number=$2`, [link.email, number])).rows[0]) {
      throw new IdentityError("CONFLICT", terms("An account already exists for this student. Sign in, or recover your account."), { action: "id.enrollment_refused", userId: null, metadata: { reason: "already_registered" } });
    }
    const userId = id("usr"), accountId = id("acct");
    await tx.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')`, [userId, link.email, input.displayName.trim()]);
    await tx.query(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ($1,$2,$3,'student',$4,false)`, [accountId, link.email, PASSKEY_ONLY_HASH, userId]);
    await tx.query(`INSERT INTO student_profiles (user_id,student_number,current_status,identity_source,campus_id,onboarded_at) VALUES ($1,$2,'identity_verified','mailbox_verification',$3,now())`, [userId, number, input.campusId]);
    await joinCampus(tx, userId, input.campusId, "mailbox_verification");
    await audit(tx, userId, "id.student_enrolled", userId, { source: "mailbox_verification" });
    return { accountId, userId };
  });
}

/** Staff application after mailbox proof: user + pending request. No account, session or permission. */
export async function completeStaffApplication(db: PostgresConnection, token: string, input: { displayName: string }): Promise<void> {
  if (!displayNameOk(input.displayName)) throw new IdentityError("VALIDATION", "Enter your name (2–80 characters).");
  await guarded(db, async (tx) => {
    const link = await consumeLink(tx, token, ["id_staff_application"]);
    if ((await tx.query(`SELECT 1 FROM users WHERE email=$1`, [link.email])).rows[0]) throw new IdentityError("CONFLICT", terms("This address already has a Mail2Go account. Sign in, or ask your centre administrator."));
    const universityId = config.registration.universityId;
    if (!universityId) throw new IdentityError("DISABLED", "Staff applications aren't available right now.");
    const userId = id("usr");
    await tx.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')`, [userId, link.email, input.displayName.trim()]);
    await tx.query(`INSERT INTO staff_access_requests (id,user_id,university_id,status,staff_number) VALUES ($1,$2,$3,'pending',$4)`, [id("sar"), userId, universityId, link.staff_number]);
    await audit(tx, userId, "staff.access_requested", userId, { source: "mail2go_id", staffNumber: link.staff_number });
  });
}

/** After an administrator approves staff access: email a single-use passkey-setup link. */
export async function sendPasskeySetupLink(tx: PostgresTransactionContext, userId: string) {
  const u = (await tx.query<{ email: string }>(`SELECT email FROM users WHERE id=$1`, [userId])).rows[0];
  if (u) await issueLink(tx, "id_passkey_setup", u.email, { userId });
}

/** Uses a passkey-setup or recovery link. Recovery revokes other sessions (and, for staff, all passkeys). */
export async function completeAccountLink(db: PostgresConnection, token: string): Promise<{ accountId: string; userId: string; method: "email_setup" | "recovery" }> {
  return guarded(db, async (tx) => {
    const link = await consumeLink(tx, token, ["id_passkey_setup", "id_recovery"]);
    const acct = (await tx.query<{ id: string; subject_id: string; disabled: boolean; staff: boolean }>(
      `SELECT la.id,la.subject_id,la.disabled,EXISTS (SELECT 1 FROM staff_profiles s WHERE s.user_id=la.subject_id) AS staff FROM legacy_auth_accounts la JOIN users u ON u.id=la.subject_id WHERE u.email=$1 AND u.status='active' FOR UPDATE OF la`, [link.email])).rows[0];
    if (!acct || acct.disabled) throw new IdentityError("DISABLED", "This account is deactivated. Contact your parcel centre.");
    if (link.purpose === "id_recovery") {
      const recovery = acct.staff ? (await tx.query<{ id: string }>(`UPDATE account_recovery_requests SET status='completed',completed_at=now() WHERE user_id=$1 AND status='approved' RETURNING id`, [acct.subject_id])).rows[0] : undefined;
      if (acct.staff && !recovery) throw new IdentityError("FORBIDDEN", "Staff recovery needs an administrator's approval first.", { action: "id.recovery_refused", userId: acct.subject_id, metadata: { reason: "not_approved" } });
      await tx.query(`DELETE FROM legacy_auth_sessions WHERE account_id=$1`, [acct.id]);
      if (acct.staff) await tx.query(`UPDATE webauthn_credentials SET revoked_at=now(),revoked_by='recovery',revoke_reason='account recovery' WHERE user_id=$1 AND revoked_at IS NULL`, [acct.subject_id]);
      await audit(tx, acct.subject_id, "id.recovery_completed", acct.subject_id, { staff: acct.staff });
      await notify(tx, acct.subject_id, terms("Mail2Go ID — Your account was recovered"), `Your account was recovered and all other sessions were signed out.${acct.staff ? " Your previous passkeys were removed; add a new one now." : " Review your passkeys and remove any you no longer have."}`);
      return { accountId: acct.id, userId: acct.subject_id, method: "recovery" as const };
    }
    await audit(tx, acct.subject_id, "id.passkey_setup_link_used", acct.subject_id);
    return { accountId: acct.id, userId: acct.subject_id, method: "email_setup" as const };
  });
}

// ---------------------------------------------------------------- recovery

/**
 * "Can't sign in?" — same reply in every case. Students get a recovery link. Staff and administrators
 * get only a pending request that a different, at-least-as-privileged administrator must approve.
 */
export async function requestRecovery(db: PostgresConnection, rawEmail: string): Promise<void> {
  const email = rawEmail.trim().toLowerCase();
  await db.transaction(async (tx) => {
    const u = (await tx.query<{ id: string; staff: boolean; student: boolean }>(`SELECT u.id,EXISTS (SELECT 1 FROM staff_profiles s WHERE s.user_id=u.id) AS staff,EXISTS (SELECT 1 FROM student_profiles p WHERE p.user_id=u.id) AS student FROM users u JOIN legacy_auth_accounts la ON la.subject_id=u.id AND la.disabled=false WHERE u.email=$1 AND u.status='active'`, [email])).rows[0];
    if (!u) return;
    if (u.staff) {
      const open = (await tx.query(`SELECT 1 FROM account_recovery_requests WHERE user_id=$1 AND status IN ('pending','approved')`, [u.id])).rows[0];
      if (!open) await tx.query(`INSERT INTO account_recovery_requests (id,user_id,status) VALUES ($1,$2,'pending')`, [id("rec"), u.id]);
      await notify(tx, u.id, terms("Mail2Go ID — Recovery requested"), "We received a request to recover your staff account. For your security an administrator must approve it first; you'll then get a recovery link at this address.");
      await audit(tx, u.id, "id.recovery_requested", u.id, { staff: true });
      return;
    }
    if (u.student) { await issueLink(tx, "id_recovery", email, { userId: u.id }); await audit(tx, u.id, "id.recovery_requested", u.id, { staff: false }); }
  });
}

/** Permissions an account holds for one centre (any scope covering it). */
async function permissionsAt(tx: PostgresTransactionContext, userId: string, centreId: string): Promise<Set<string>> {
  const r = await tx.query<{ permission: string }>(`SELECT DISTINCT g.permission FROM permission_grants g JOIN collection_centres cc ON cc.id=$2 JOIN campuses cp ON cp.id=cc.campus_id
    WHERE g.user_id=$1 AND g.revoked_at IS NULL AND ((g.scope_type='centre' AND g.scope_id=cc.id) OR (g.scope_type='campus' AND g.scope_id=cp.id) OR (g.scope_type='university' AND g.scope_id=cp.university_id))`, [userId, centreId]);
  return new Set(r.rows.map((x) => x.permission));
}

export async function listRecoveryRequests(db: PostgresConnection, actorId: string) {
  return (await db.query(`SELECT r.id,r.requested_at AS "requestedAt",u.email,u.display_name AS name,sp.collection_centre_id AS "centreId" FROM account_recovery_requests r JOIN users u ON u.id=r.user_id JOIN staff_profiles sp ON sp.user_id=r.user_id
    WHERE r.status='pending' AND r.user_id<>$1 AND EXISTS (SELECT 1 FROM permission_grants g JOIN collection_centres cc ON cc.id=sp.collection_centre_id JOIN campuses cp ON cp.id=cc.campus_id
      WHERE g.user_id=$1 AND g.permission='admin.staff.manage' AND g.revoked_at IS NULL AND ((g.scope_type='centre' AND g.scope_id=cc.id) OR (g.scope_type='campus' AND g.scope_id=cp.id) OR (g.scope_type='university' AND g.scope_id=cp.university_id)))
    ORDER BY r.requested_at`, [actorId])).rows;
}

/**
 * Approve/reject staff recovery. The approver must be someone else, administer the person's centre, and
 * hold every permission the person holds there — so one administrator cannot take over a stronger account.
 */
export async function decideRecovery(db: PostgresConnection, actorId: string, requestId: string, approve: boolean, note?: string) {
  await guarded(db, async (tx) => {
    const req = (await tx.query<{ user_id: string; centre_id: string; email: string }>(`SELECT r.user_id,sp.collection_centre_id AS centre_id,u.email FROM account_recovery_requests r JOIN staff_profiles sp ON sp.user_id=r.user_id JOIN users u ON u.id=r.user_id WHERE r.id=$1 AND r.status='pending' FOR UPDATE OF r`, [requestId])).rows[0];
    if (!req) throw new IdentityError("NOT_FOUND", "Request not found or already decided.");
    if (req.user_id === actorId) throw new IdentityError("FORBIDDEN", "You can't approve your own recovery.", { action: "id.recovery_decision_refused", userId: actorId, metadata: { reason: "self", requestId } });
    const mine = await permissionsAt(tx, actorId, req.centre_id), theirs = await permissionsAt(tx, req.user_id, req.centre_id);
    if (!mine.has("admin.staff.manage") || [...theirs].some((p) => !mine.has(p))) throw new IdentityError("FORBIDDEN", "Only an administrator with at least this person's permissions can decide this recovery.", { action: "id.recovery_decision_refused", userId: actorId, metadata: { reason: "insufficient_privilege", requestId } });
    await tx.query(`UPDATE account_recovery_requests SET status=$2,decided_by=$3,decided_at=now(),decision_note=$4 WHERE id=$1`, [requestId, approve ? "approved" : "rejected", actorId, note?.slice(0, 300) ?? null]);
    await audit(tx, actorId, approve ? "id.recovery_approved" : "id.recovery_rejected", req.user_id, { requestId });
    if (approve) await issueLink(tx, "id_recovery", req.email, { userId: req.user_id });
    else await notify(tx, req.user_id, terms("Mail2Go ID — Recovery request declined"), "An administrator declined the request to recover your staff account. Contact your centre administrator if you need help.");
  });
}

// ---------------------------------------------------------------- sessions

export interface IdSession { token: string; expiresAt: Date; sessionId: string }

/** New random session (never reuses a presented token: no session fixation). */
export async function createSession(db: PostgresConnection | PostgresTransactionContext, accountId: string, method: string, userAgent?: string): Promise<IdSession> {
  const token = randomBytes(32).toString("base64url"), sessionId = id("ses"), expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.query(`INSERT INTO legacy_auth_sessions (token_hash,account_id,created_at,expires_at,session_id,auth_method,user_agent,last_seen_at,reauth_at) VALUES ($1,$2,now(),$3,$4,$5,$6,now(),$7)`,
    // A passkey sign-in, or a just-completed enrolment / setup / recovery ceremony (which is itself the strong
    // check — for staff recovery it includes another administrator's approval), counts as freshly verified,
    // so a replacement device can enrol a passkey and the lost one can be removed.
    [sha256(token), accountId, expiresAt, sessionId, method, userAgent?.slice(0, 200) ?? null, ["passkey", "recovery", "email_setup", "email_enrollment"].includes(method) ? new Date() : null]);
  return { token, expiresAt, sessionId };
}

export async function listSessions(db: PostgresConnection, userId: string, currentToken: string) {
  return (await db.query(`SELECT s.session_id AS id,s.auth_method AS method,s.user_agent AS "userAgent",s.created_at AS "createdAt",s.last_seen_at AS "lastSeenAt",s.expires_at AS "expiresAt",(s.token_hash=$2) AS current
    FROM legacy_auth_sessions s JOIN legacy_auth_accounts la ON la.id=s.account_id WHERE la.subject_id=$1 AND s.expires_at>now() ORDER BY s.created_at DESC`, [userId, sha256(currentToken)])).rows;
}

export async function revokeSessions(db: PostgresConnection, userId: string, currentToken: string, which: { sessionId?: string; others?: boolean }) {
  const r = await db.transaction(async (tx) => {
    const res = which.others
      ? await tx.query(`DELETE FROM legacy_auth_sessions s USING legacy_auth_accounts la WHERE la.id=s.account_id AND la.subject_id=$1 AND s.token_hash<>$2 RETURNING s.session_id`, [userId, sha256(currentToken)])
      : await tx.query(`DELETE FROM legacy_auth_sessions s USING legacy_auth_accounts la WHERE la.id=s.account_id AND la.subject_id=$1 AND s.session_id=$2 RETURNING s.session_id`, [userId, which.sessionId]);
    await audit(tx, userId, "id.sessions_revoked", userId, { count: res.rows.length });
    return res.rows.length;
  });
  if (!r && !which.others) throw new IdentityError("NOT_FOUND", "Session not found.");
  return r;
}

/**
 * Throws unless the session completed a passkey check within the re-authentication window. With
 * `freshEmailCode`, a session created by an email code within that window also counts — used only for
 * adding a passkey (recovery after a lost device), never for administrative step-up.
 */
export async function requireRecentPasskey(db: PostgresConnection, token: string, opts: { freshEmailCode?: boolean } = {}) {
  const r = (await db.query<{ ok: boolean }>(`SELECT ((reauth_at IS NOT NULL AND reauth_at > now() - ($2 * interval '1 minute')) OR ($3 AND auth_method='email_otp' AND created_at > now() - ($2 * interval '1 minute'))) AS ok FROM legacy_auth_sessions WHERE token_hash=$1`, [sha256(token), config.id.reauthMinutes, !!opts.freshEmailCode])).rows[0];
  if (!r?.ok) throw new IdentityError("REAUTH_REQUIRED", "Confirm it's you with your passkey to continue.");
}

// ---------------------------------------------------------------- passkeys (WebAuthn)

async function saveChallenge(db: PostgresConnection, challenge: string, purpose: "registration" | "authentication" | "reauthentication", userId: string | null) {
  await db.query(`DELETE FROM webauthn_challenges WHERE expires_at < now() - interval '1 hour'`);
  await db.query(`INSERT INTO webauthn_challenges (id,challenge,purpose,user_id,expires_at) VALUES ($1,$2,$3,$4,$5)`, [id("chl"), challenge, purpose, userId, new Date(Date.now() + config.id.challengeTtlMs)]);
}

/** Single-use: the challenge the client echoed must be one we issued, unexpired, for this purpose (and user). */
async function takeChallenge(tx: PostgresTransactionContext, clientDataJSON: string, purpose: string, userId: string | null): Promise<string> {
  let challenge: string;
  try { challenge = JSON.parse(Buffer.from(clientDataJSON, "base64url").toString("utf8")).challenge; } catch { throw new IdentityError("INVALID", "The passkey response was malformed."); }
  const row = (await tx.query<{ challenge: string }>(`UPDATE webauthn_challenges SET used_at=now() WHERE challenge=$1 AND purpose=$2 AND used_at IS NULL AND expires_at>now() AND user_id IS NOT DISTINCT FROM $3 RETURNING challenge`, [challenge, purpose, userId])).rows[0];
  if (!row) throw new IdentityError("INVALID", "This passkey request expired or was already used. Try again.");
  return row.challenge;
}

export async function registrationOptions(db: PostgresConnection, userId: string) {
  const u = (await db.query<{ email: string; display_name: string | null }>(`SELECT email,display_name FROM users WHERE id=$1`, [userId])).rows[0];
  if (!u) throw new IdentityError("NOT_FOUND", "Account not found.");
  const existing = (await db.query<{ id: string; transports: string[] | null }>(`SELECT id,transports FROM webauthn_credentials WHERE user_id=$1 AND revoked_at IS NULL`, [userId])).rows;
  const options = await generateRegistrationOptions({
    rpName: config.id.rpName, rpID: config.id.rpId,
    userName: u.email, userDisplayName: u.display_name ?? u.email,
    userID: new Uint8Array(createHash("sha256").update(`mail2go-id:${userId}`).digest()),   // opaque, stable, not the email
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({ id: c.id, transports: (c.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    timeout: config.id.challengeTtlMs,
  });
  await saveChallenge(db, options.challenge, "registration", userId);
  return options;
}

export async function verifyRegistration(db: PostgresConnection, userId: string, response: RegistrationResponseJSON, name: string) {
  const label = name.trim().slice(0, 60) || "Passkey";
  return guarded(db, async (tx) => {
    const challenge = await takeChallenge(tx, response.response.clientDataJSON, "registration", userId);
    let verification;
    try {
      verification = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: config.id.origins, expectedRPID: config.id.rpId, requireUserVerification: true });
    } catch {
      throw new IdentityError("INVALID", "This passkey couldn't be verified.", { action: "id.passkey_registration_refused", userId, metadata: { reason: "verification_failed" } });
    }
    if (!verification.verified || !verification.registrationInfo) throw new IdentityError("INVALID", "This passkey couldn't be verified.");
    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const clash = (await tx.query<{ user_id: string }>(`SELECT user_id FROM webauthn_credentials WHERE id=$1`, [credential.id])).rows[0];
    if (clash) throw new IdentityError("CONFLICT", "This passkey is already registered.", { action: "id.passkey_registration_refused", userId, metadata: { reason: clash.user_id === userId ? "duplicate" : "credential_of_other_account" } });
    await tx.query(`INSERT INTO webauthn_credentials (id,user_id,public_key,sign_count,transports,device_type,backed_up,name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [credential.id, userId, Buffer.from(credential.publicKey), credential.counter, credential.transports ?? null, credentialDeviceType, credentialBackedUp, label]);
    await tx.query(`UPDATE legacy_auth_accounts SET password_hash=CASE WHEN password_hash LIKE '!%' THEN $2 ELSE password_hash END WHERE subject_id=$1`, [userId, PASSKEY_ONLY_HASH]);
    await audit(tx, userId, "id.passkey_registered", userId, { credentialId: credential.id.slice(0, 12), name: label });
    await notify(tx, userId, terms("Mail2Go ID — New passkey added"), tt`A passkey named “${label}” was added to your Mail2Go ID.`);
    return { id: credential.id, name: label };
  });
}

/** Discoverable-credential sign-in (no username, so nothing reveals whether an account exists). */
export async function authenticationOptions(db: PostgresConnection, purpose: "authentication" | "reauthentication" = "authentication", userId: string | null = null) {
  const allow = userId ? (await db.query<{ id: string; transports: string[] | null }>(`SELECT id,transports FROM webauthn_credentials WHERE user_id=$1 AND revoked_at IS NULL`, [userId])).rows : [];
  const options = await generateAuthenticationOptions({ rpID: config.id.rpId, userVerification: "required", timeout: config.id.challengeTtlMs, allowCredentials: allow.map((c) => ({ id: c.id, transports: (c.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined })) });
  await saveChallenge(db, options.challenge, purpose, userId);
  return options;
}

/** Verifies a passkey assertion; for re-authentication the credential must belong to `expectUserId`. */
export async function verifyAuthentication(db: PostgresConnection, response: AuthenticationResponseJSON, purpose: "authentication" | "reauthentication" = "authentication", expectUserId: string | null = null): Promise<{ userId: string; accountId: string }> {
  return guarded(db, async (tx) => {
    const challenge = await takeChallenge(tx, response.response.clientDataJSON, purpose, expectUserId);
    const cred = (await tx.query<{ id: string; user_id: string; public_key: Buffer; sign_count: string; transports: string[] | null; account_id: string | null; disabled: boolean | null; status: string }>(
      `SELECT c.id,c.user_id,c.public_key,c.sign_count,c.transports,la.id AS account_id,la.disabled,CASE WHEN EXISTS (SELECT 1 FROM eligible_identities ei WHERE ei.user_id=c.user_id AND ei.status<>'active') THEN 'ineligible' ELSE u.status END AS status FROM webauthn_credentials c JOIN users u ON u.id=c.user_id LEFT JOIN legacy_auth_accounts la ON la.subject_id=c.user_id WHERE c.id=$1 AND c.revoked_at IS NULL FOR UPDATE OF c`, [response.id])).rows[0];
    // One message for unknown, revoked or someone else's passkey.
    const refuse = (reason: string, userId: string | null = null) => new IdentityError("INVALID", "This passkey can't be used to sign in.", { action: "id.passkey_sign_in_refused", userId, metadata: { reason } });
    if (!cred) throw refuse("unknown_or_revoked_credential");
    if (expectUserId && cred.user_id !== expectUserId) throw refuse("credential_of_other_account", expectUserId);
    if (!cred.account_id || cred.disabled || cred.status !== "active") throw refuse("account_disabled", cred.user_id);
    let verification;
    try {
      verification = await verifyAuthenticationResponse({ response, expectedChallenge: challenge, expectedOrigin: config.id.origins, expectedRPID: config.id.rpId, requireUserVerification: true,
        credential: { id: cred.id, publicKey: new Uint8Array(cred.public_key), counter: Number(cred.sign_count), transports: (cred.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined } });
    } catch (error) {
      // SimpleWebAuthn rejects a non-increasing counter itself; keep that distinct in the audit trail.
      throw refuse(error instanceof Error && /counter/i.test(error.message) ? "sign_count_regression" : "verification_failed", cred.user_id);
    }
    if (!verification.verified) throw refuse("verification_failed", cred.user_id);
    const next = verification.authenticationInfo.newCounter, prev = Number(cred.sign_count);
    // A counter that doesn't increase (when the authenticator uses one) suggests a cloned authenticator.
    if ((next > 0 || prev > 0) && next <= prev) throw refuse("sign_count_regression", cred.user_id);
    await tx.query(`UPDATE webauthn_credentials SET sign_count=$2,last_used_at=now() WHERE id=$1`, [cred.id, next]);
    await audit(tx, cred.user_id, purpose === "reauthentication" ? "id.reauthenticated" : "id.passkey_sign_in", cred.user_id, { credentialId: cred.id.slice(0, 12) });
    return { userId: cred.user_id, accountId: cred.account_id };
  });
}

export async function listPasskeys(db: PostgresConnection, userId: string) {
  return (await db.query(`SELECT id,name,device_type AS "deviceType",backed_up AS "backedUp",created_at AS "createdAt",last_used_at AS "lastUsedAt" FROM webauthn_credentials WHERE user_id=$1 AND revoked_at IS NULL ORDER BY created_at`, [userId])).rows;
}

export async function renamePasskey(db: PostgresConnection, userId: string, credentialId: string, name: string) {
  const label = name.trim().slice(0, 60);
  if (!label) throw new IdentityError("VALIDATION", "Give the passkey a name.");
  const r = await db.query(`UPDATE webauthn_credentials SET name=$3 WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id`, [credentialId, userId, label]);
  if (!r.rows[0]) throw new IdentityError("NOT_FOUND", "Passkey not found.");
}

/** Removes one of the caller's own passkeys. The last passkey of a passkey-only account can't be removed. */
export async function revokePasskey(db: PostgresConnection, userId: string, credentialId: string) {
  await db.transaction(async (tx) => {
    const active = (await tx.query<{ id: string }>(`SELECT id FROM webauthn_credentials WHERE user_id=$1 AND revoked_at IS NULL FOR UPDATE`, [userId])).rows;
    if (!active.some((c) => c.id === credentialId)) throw new IdentityError("NOT_FOUND", "Passkey not found.");
    const passkeyOnly = (await tx.query(`SELECT 1 FROM legacy_auth_accounts WHERE subject_id=$1 AND password_hash=$2`, [userId, PASSKEY_ONLY_HASH])).rows[0];
    const otherMethod = (await tx.query(`SELECT 1 FROM identity_provider_accounts WHERE user_id=$1`, [userId])).rows[0];
    if (active.length === 1 && passkeyOnly && !otherMethod) throw new IdentityError("CONFLICT", "Add another passkey before removing your only one.");
    await tx.query(`UPDATE webauthn_credentials SET revoked_at=now(),revoked_by=$2,revoke_reason='removed by owner' WHERE id=$1`, [credentialId, userId]);
    await audit(tx, userId, "id.passkey_removed", userId, { credentialId: credentialId.slice(0, 12) });
    await notify(tx, userId, terms("Mail2Go ID — Passkey removed"), terms("A passkey was removed from your Mail2Go ID."));
  });
}

export async function markReauthenticated(db: PostgresConnection, token: string) {
  await db.query(`UPDATE legacy_auth_sessions SET reauth_at=now(),last_seen_at=now() WHERE token_hash=$1`, [sha256(token)]);
}

