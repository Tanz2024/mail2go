import { createHash, randomBytes } from "node:crypto";
import { config } from "../config";
import { renderBrandedEmail } from "../email/design";
import { generateOtp, hashOtp, limitKey, OTP_PLACEHOLDER, otpMatches, otpSecretUsable, sealOtp } from "../otp-crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { createSession, type IdSession } from "./identity";

/**
 * Passwordless sign-in with a six-digit code sent to the institutional mailbox.
 *
 * Only an identity in the authoritative registry (eligible_identities, migration 0012) can receive a
 * code: the id must exist, the address must be exactly the registered one, and the record must be
 * active. Every refusal happens BEFORE a challenge, an outbox row or any provider call exists, and the
 * caller always gets the same reply, so the endpoint can't be used to probe the registry.
 *
 * Throttling lives in PostgreSQL under per-identity and per-address advisory locks, keyed by HMACs, and
 * counts every request (eligible or not) the same way. The registry — not mailbox proof — decides
 * whether the person is a current student or staff member.
 */

const PURPOSE = "sign_in";
const sha256 = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;

export type IdentityType = "student" | "staff";
export type RefusalReason = "format" | "id_mismatch" | "unknown_identity" | "email_mismatch" | "inactive" | "revoked" | "account_disabled" | "registry_empty" | "identity_conflict";

async function audit(tx: PostgresTransactionContext, actorId: string | null, action: string, entityId: string | null, metadata: Record<string, unknown> = {}, centreId: string | null = null) {
  await tx.query(`INSERT INTO audit_events (id,actor_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,$2,$3,$4,'identity',$5,$6::jsonb,$7)`, [id("audit"), actorId, centreId, action, entityId, JSON.stringify(metadata), sha256(`${id("event")}:${action}`)]);
}

// ---------------------------------------------------------------- address rules

export const normalizeIdentityNumber = (v: string) => v.trim().toUpperCase().replace(/\s+/g, "");
const IDENTITY_NUMBER = /^[A-Z0-9-]{3,20}$/;

/** number is null when the address carries none and none was typed: the registered address is then the key. */
export type Classified = { type: IdentityType; email: string; number: string | null } | { type: null; reason: "format" | "staff_id_required" };

/**
 * Which registry an address belongs to, by the operator-confirmed address rules. A student address
 * carries the student number; a staff address needs the staff id typed alongside it. The result is only
 * a lookup key — it says nothing about whether the person exists.
 *
 * Without a student address rule (residents, tenants or employees with ordinary addresses) the sign-in
 * area decides which list is searched, and the registry decides everything else.
 */
export function classifyAddress(rawEmail: string, rawNumber?: string, expectedRole?: IdentityType): Classified & { mismatch?: boolean } {
  const email = rawEmail.trim().toLowerCase();
  const typed = rawNumber ? normalizeIdentityNumber(rawNumber) : "";
  const student = config.otp.studentEmailPattern?.exec(email);
  if (student && student[0].length === email.length && student[1]) {
    const number = normalizeIdentityNumber(student[1]);
    return { type: "student", email, number, mismatch: !!typed && typed !== number };
  }
  const memberAllowed = !config.otp.studentEmailPattern && (config.otp.memberDomainPattern?.test(email) ?? true);
  const staffRule = config.otp.staffEmailPattern;
  // An address can fit both lists (an office where everyone shares one domain): the sign-in area decides.
  const isStaff = staffRule ? staffRule.test(email) && !(expectedRole === "student" && memberAllowed) : expectedRole === "staff";
  if (isStaff) {
    if (!typed) return { type: null, reason: "staff_id_required" };
    if (!IDENTITY_NUMBER.test(typed)) return { type: null, reason: "format" };
    return { type: "staff", email, number: typed };
  }
  if (memberAllowed) return typed && !IDENTITY_NUMBER.test(typed) ? { type: null, reason: "format" } : { type: "student", email, number: typed || null };
  return { type: null, reason: "format" };
}

// ---------------------------------------------------------------- readiness (fail closed)

export interface OtpReadiness { ready: boolean; blockers: string[]; activeStudents: number; activeStaff: number }

/** Email codes are offered only when every prerequisite holds; otherwise the reasons are reported. */
export async function otpReadiness(db: Pick<PostgresConnection, "query">): Promise<OtpReadiness> {
  const blockers: string[] = [];
  if (!config.otp.enabled) blockers.push("UNIMAIL_OTP_ENABLED is not true");
  if (!otpSecretUsable()) blockers.push("UNIMAIL_OTP_SECRET is missing or shorter than 32 characters");
  const universityId = config.registration.universityId;
  if (!universityId) blockers.push("UNIMAIL_REGISTRATION_UNIVERSITY_ID is not set");
  const counts = universityId ? (await db.query<{ students: number; staff: number }>(`SELECT count(*) FILTER (WHERE identity_type='student')::int AS students,count(*) FILTER (WHERE identity_type='staff')::int AS staff FROM eligible_identities WHERE university_id=$1 AND status='active'`, [universityId])).rows[0] : { students: 0, staff: 0 };
  if (universityId && counts.students + counts.staff === 0) blockers.push("no active records in the authoritative eligibility registry (import an approved roster first)");
  return { ready: blockers.length === 0, blockers, activeStudents: counts.students, activeStaff: counts.staff };
}

// ---------------------------------------------------------------- request a code

export type RequestOutcome =
  | { kind: "accepted"; challengeId: string }
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "unavailable" };

const otpEmail = () => {
  const subject = "Your Mail2Go sign-in code · Kod log masuk Mail2Go";
  const body = [
    `Your Mail2Go sign-in code is ${OTP_PLACEHOLDER}.`,
    "It expires in 5 minutes and can be used once.",
    "",
    `Kod log masuk Mail2Go anda ialah ${OTP_PLACEHOLDER}.`,
    "Kod ini tamat tempoh dalam 5 minit dan hanya boleh digunakan sekali.",
    "",
    "Never share this code — Mail2Go staff will never ask for it. If you didn't try to sign in, you can ignore this email.",
    "Jangan kongsi kod ini. Jika anda tidak cuba log masuk, abaikan e-mel ini.",
    "",
    "Mail2Go — Secure Campus Parcel Access",
  ].join("\n");
  return { subject, body, html: renderBrandedEmail({ subject, body, preheader: "Your sign-in code expires in 5 minutes." }) };
};

/** Lock order is fixed (sorted keys) so two requests touching the same pair can't deadlock. */
async function lockKeys(tx: PostgresTransactionContext, keys: string[]) {
  for (const k of [...new Set(keys)].sort()) await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`otp:${k}`]);
}

async function record(tx: PostgresTransactionContext, keys: { identity: string; email: string; ip: string | null }, outcome: string, reason: string | null = null) {
  await tx.query(`INSERT INTO otp_request_events (identity_key,email_key,ip_key,outcome,reason) VALUES ($1,$2,$3,$4,$5)`, [keys.identity, keys.email, keys.ip, outcome, reason]);
}

/** Seconds until the first throttle that applies to this key clears, or null when none applies. */
async function throttled(tx: PostgresTransactionContext, column: "identity_key" | "email_key", key: string): Promise<number | null> {
  const o = config.otp;
  const r = (await tx.query<{ last: Date | null; n15: number; n24: number; oldest15: Date | null; oldest24: Date | null }>(
    `SELECT max(at) AS last,
            count(*) FILTER (WHERE at > now() - interval '15 minutes')::int AS n15, count(*)::int AS n24,
            min(at) FILTER (WHERE at > now() - interval '15 minutes') AS oldest15, min(at) AS oldest24
       FROM otp_request_events WHERE ${column}=$1 AND at > now() - interval '24 hours' AND outcome IN ('sent','refused','budget_exhausted')`, [key])).rows[0];
  const now = Date.now(), secs = (until: number) => Math.max(1, Math.ceil((until - now) / 1000));
  if (r.n24 >= o.perIdentity24h && r.oldest24) return secs(new Date(r.oldest24).getTime() + 24 * 60 * 60_000);
  if (r.n15 >= o.perIdentity15m && r.oldest15) return secs(new Date(r.oldest15).getTime() + 15 * 60_000);
  if (r.last && now - new Date(r.last).getTime() < o.resendIntervalMs) return secs(new Date(r.last).getTime() + o.resendIntervalMs);
  return null;
}

async function budgetAlert(tx: PostgresTransactionContext, sentToday: number) {
  const threshold = Math.floor(config.otp.dailyBudget * config.otp.budgetAlertRatio);
  if (sentToday < threshold) return;
  const day = new Date().toISOString().slice(0, 10), action = sentToday >= config.otp.dailyBudget ? "otp.email_budget_exhausted" : "otp.email_budget_threshold";
  const seen = (await tx.query(`SELECT 1 FROM security_events WHERE action=$1 AND at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' LIMIT 1`, [action])).rows[0];
  if (seen) return;
  await tx.query(`INSERT INTO security_events (id,action,detail) VALUES ($1,$2,$3)`, [id("sec"), action, JSON.stringify({ day, sentToday, budget: config.otp.dailyBudget })]);
  console.warn(JSON.stringify({ level: "warn", event: action, day, sentToday, budget: config.otp.dailyBudget }));
}

interface RegistryRow { id: string; university_id: string; identity_type: IdentityType; identity_number: string; email: string; status: string; campus_id: string | null; user_id: string | null; account_disabled: boolean | null; user_status: string | null }

async function registryRow(tx: Pick<PostgresTransactionContext, "query">, universityId: string, type: IdentityType, number: string | null, lock = false, email = "") {
  return (await tx.query<RegistryRow>(
    `SELECT ei.id,ei.university_id,ei.identity_type,ei.identity_number,ei.email::text AS email,ei.status,ei.campus_id,ei.user_id,la.disabled AS account_disabled,u.status AS user_status
       FROM eligible_identities ei LEFT JOIN users u ON u.id=ei.user_id LEFT JOIN legacy_auth_accounts la ON la.subject_id=ei.user_id
      WHERE ei.university_id=$1 AND ei.identity_type=$2 AND ${number === null ? "ei.email=$3" : "ei.identity_number=$3"}${lock ? " FOR UPDATE OF ei" : ""}`, [universityId, type, number ?? email])).rows[0];
}

function refusal(row: RegistryRow | undefined, email: string): RefusalReason | null {
  if (!row) return "unknown_identity";
  if (row.email !== email) return "email_mismatch";
  if (row.status === "revoked") return "revoked";
  if (row.status !== "active") return "inactive";
  if (row.user_id && (row.account_disabled || (row.user_status && row.user_status !== "active"))) return "account_disabled";
  return null;
}

/**
 * Validates the identity against the registry and, only if every check passes, creates one challenge
 * and queues one email. Ineligible, mismatched and throttled requests write no challenge and no outbox row.
 */
export async function requestOtp(db: PostgresConnection, input: { email: string; identityNumber?: string; expectedRole?: IdentityType; ip?: string }): Promise<RequestOutcome> {
  const readiness = await otpReadiness(db);
  if (!readiness.ready) return { kind: "unavailable" };
  const universityId = config.registration.universityId!;
  const c = classifyAddress(input.email, input.identityNumber, input.expectedRole);
  // Keys exist for every request so ineligible identities are throttled exactly like eligible ones.
  const typed = input.identityNumber ? normalizeIdentityNumber(input.identityNumber) : "";
  // Without a typed number the registered one is looked up, so a lockout after wrong codes applies however the
  // person was identified. The reply never reveals whether this found anyone.
  const knownNumber = c.type && c.number === null ? (await registryRow(db, universityId, c.type, null, false, c.email))?.identity_number : undefined;
  const keys = {
    identity: limitKey("identity", c.type ? `${c.type}:${c.number ?? knownNumber ?? c.email}` : `unclassified:${typed}:${input.email.trim().toLowerCase()}`),
    email: limitKey("email", input.email.trim().toLowerCase()),
    ip: input.ip ? limitKey("ip", input.ip) : null,
  };
  const challengeId = id("otp");
  return db.transaction(async (tx) => {
    await lockKeys(tx, [keys.identity, keys.email]);
    if (keys.ip) {
      const n = (await tx.query<{ n: number; oldest: Date | null }>(`SELECT count(*)::int AS n,min(at) AS oldest FROM otp_request_events WHERE ip_key=$1 AND at > now() - interval '15 minutes'`, [keys.ip])).rows[0];
      if (n.n >= config.otp.perIp15m) { await record(tx, keys, "rate_limited", "ip"); return { kind: "rate_limited" as const, retryAfterSeconds: Math.max(1, Math.ceil((new Date(n.oldest!).getTime() + 15 * 60_000 - Date.now()) / 1000)) }; }
    }
    const lock = (await tx.query<{ until: Date }>(`SELECT locked_until AS until FROM otp_lockouts WHERE identity_key=$1 AND locked_until > now()`, [keys.identity])).rows[0];
    if (lock) { await record(tx, keys, "cooldown", "verification_lockout"); return { kind: "rate_limited" as const, retryAfterSeconds: Math.ceil((new Date(lock.until).getTime() - Date.now()) / 1000) }; }
    for (const [column, key] of [["identity_key", keys.identity], ["email_key", keys.email]] as const) {
      const wait = await throttled(tx, column, key);
      if (wait !== null) { await record(tx, keys, "rate_limited", column === "identity_key" ? "identity" : "email"); return { kind: "rate_limited" as const, retryAfterSeconds: wait }; }
    }
    // Provider-spend guard, checked before eligibility so the reply never depends on the registry.
    const sentToday = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM otp_request_events WHERE outcome='sent' AND at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`)).rows[0].n;
    if (sentToday >= config.otp.dailyBudget) { await record(tx, keys, "budget_exhausted"); await budgetAlert(tx, sentToday); return { kind: "unavailable" as const }; }

    const refuse = async (reason: RefusalReason | "staff_id_required") => {
      await record(tx, keys, "refused", reason);
      await audit(tx, null, "auth.otp_refused", null, { reason });
      return { kind: "accepted" as const, challengeId };
    };
    if (!c.type) return refuse(c.reason);
    if (c.mismatch) return refuse("id_mismatch");
    const row = await registryRow(tx, universityId, c.type, c.number, true, c.email);
    const reason = refusal(row, c.email);
    if (reason || !row) return refuse(reason ?? "unknown_identity");

    // A newer code replaces any open one; its queued email is cancelled and its ciphertext dropped.
    const old = (await tx.query<{ id: string }>(`UPDATE otp_challenges SET superseded_at=now() WHERE eligible_identity_id=$1 AND consumed_at IS NULL AND superseded_at IS NULL RETURNING id`, [row.id])).rows.map((r) => r.id);
    if (old.length) await tx.query(`UPDATE email_outbox SET status='cancelled',secret_ciphertext=NULL WHERE otp_challenge_id=ANY($1::text[]) AND status IN ('pending','failed')`, [old]);

    const code = generateOtp();
    await tx.query(`INSERT INTO otp_challenges (id,user_id,email,purpose,code_hash,expires_at,max_attempts,requested_ip_hash,eligible_identity_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [challengeId, row.user_id, row.email, PURPOSE, hashOtp(code, { challengeId, identityId: row.id, purpose: PURPOSE }), new Date(Date.now() + config.otp.ttlMs), config.otp.maxAttempts, keys.ip, row.id]);
    const mail = otpEmail();
    await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,html_body,kind,status,attempts,next_attempt_at,idempotency_key,secret_ciphertext,otp_challenge_id,created_at) VALUES ($1,NULL,$2,$3,$4,$5,'otp','pending',0,now(),$6,$7,$8,now())`,
      [id("outbox"), row.email, mail.subject, mail.body, mail.html, `otp:${challengeId}`, sealOtp(code, challengeId), challengeId]);
    await record(tx, keys, "sent");
    await audit(tx, row.user_id, "auth.otp_sent", row.user_id, { identityType: row.identity_type, challengeId });
    await budgetAlert(tx, sentToday + 1);
    return { kind: "accepted" as const, challengeId };
  });
}

// ---------------------------------------------------------------- verify a code and sign in

export type VerifyOutcome =
  | { kind: "signed_in"; session: IdSession; userId: string; role: IdentityType; needsCentre: boolean; onboarding: boolean; firstSignIn: boolean }
  | { kind: "invalid"; attemptsLeft: number | null }
  | { kind: "expired" }
  | { kind: "locked"; retryAfterSeconds: number }
  | { kind: "refused" };

const CHALLENGE_ID = /^otp_[0-9a-f]{32}$/;

/**
 * Checks a code under a row lock (so two concurrent submissions can't both succeed), consumes it, then
 * provisions or finds the account and creates the session — all in one transaction. Wrong guesses are
 * committed (never rolled back), and the fifth starts a temporary, progressive cooldown for the identity.
 */
export async function verifyOtp(db: PostgresConnection, input: { challengeId: string; code: string; userAgent?: string }): Promise<VerifyOutcome> {
  if (!CHALLENGE_ID.test(input.challengeId) || !/^[0-9]{6}$/.test(input.code)) return { kind: "invalid", attemptsLeft: null };
  return db.transaction(async (tx): Promise<VerifyOutcome> => {
    const ch = (await tx.query<{ id: string; code_hash: string; expires_at: Date; attempt_count: number; max_attempts: number; consumed_at: Date | null; superseded_at: Date | null; eligible_identity_id: string; identity_type: IdentityType; identity_number: string }>(
      `SELECT c.id,c.code_hash,c.expires_at,c.attempt_count,c.max_attempts,c.consumed_at,c.superseded_at,c.eligible_identity_id,ei.identity_type,ei.identity_number
         FROM otp_challenges c JOIN eligible_identities ei ON ei.id=c.eligible_identity_id WHERE c.id=$1 AND c.purpose=$2 FOR UPDATE OF c`, [input.challengeId, PURPOSE])).rows[0];
    // An unknown id (including the decoy handed out for an ineligible request) looks like a wrong code.
    if (!ch) return { kind: "invalid", attemptsLeft: null };
    const identityKey = limitKey("identity", `${ch.identity_type}:${ch.identity_number}`);
    const lock = (await tx.query<{ until: Date }>(`SELECT locked_until AS until FROM otp_lockouts WHERE identity_key=$1 AND locked_until > now()`, [identityKey])).rows[0];
    if (lock) return { kind: "locked", retryAfterSeconds: Math.ceil((new Date(lock.until).getTime() - Date.now()) / 1000) };
    if (ch.consumed_at || ch.superseded_at || new Date(ch.expires_at).getTime() <= Date.now() || ch.attempt_count >= ch.max_attempts) return { kind: "expired" };

    if (!otpMatches(input.code, ch.code_hash, { challengeId: ch.id, identityId: ch.eligible_identity_id, purpose: PURPOSE })) {
      const attempts = ch.attempt_count + 1;
      await tx.query(`UPDATE otp_challenges SET attempt_count=$2 WHERE id=$1`, [ch.id, attempts]);
      await audit(tx, null, "auth.otp_failed", null, { challengeId: ch.id, attempts });
      if (attempts < ch.max_attempts) return { kind: "invalid", attemptsLeft: ch.max_attempts - attempts };
      // Progressive, always temporary: 15, 30, then 60 minutes for repeated lockouts within 24 hours.
      const prev = (await tx.query<{ lockouts: number; last: Date | null }>(`SELECT lockouts,last_lockout_at AS last FROM otp_lockouts WHERE identity_key=$1 FOR UPDATE`, [identityKey])).rows[0];
      const recent = prev?.last && Date.now() - new Date(prev.last).getTime() < 24 * 60 * 60_000 ? prev.lockouts : 0;
      const ms = Math.min(config.otp.lockoutMs * 2 ** recent, config.otp.lockoutMaxMs);
      await tx.query(`INSERT INTO otp_lockouts (identity_key,failures,locked_until,lockouts,last_lockout_at,updated_at) VALUES ($1,$2,$3,$4,now(),now())
        ON CONFLICT (identity_key) DO UPDATE SET failures=otp_lockouts.failures+EXCLUDED.failures,locked_until=EXCLUDED.locked_until,lockouts=EXCLUDED.lockouts,last_lockout_at=now(),updated_at=now()`, [identityKey, attempts, new Date(Date.now() + ms), recent + 1]);
      await audit(tx, null, "auth.otp_lockout", null, { challengeId: ch.id, minutes: ms / 60_000 });
      return { kind: "locked", retryAfterSeconds: Math.ceil(ms / 1000) };
    }

    // Consume first: whatever happens next, this code can never be used again.
    await tx.query(`UPDATE otp_challenges SET consumed_at=now(),attempt_count=attempt_count+1 WHERE id=$1`, [ch.id]);
    await tx.query(`UPDATE email_outbox SET status='cancelled',secret_ciphertext=NULL WHERE otp_challenge_id=$1 AND status IN ('pending','failed')`, [ch.id]);
    // The registry is re-read under lock: a record revoked after the code was sent no longer signs in.
    const row = (await tx.query<RegistryRow>(`SELECT ei.id,ei.university_id,ei.identity_type,ei.identity_number,ei.email::text AS email,ei.status,ei.campus_id,ei.user_id,NULL::boolean AS account_disabled,NULL::text AS user_status FROM eligible_identities ei WHERE ei.id=$1 FOR UPDATE`, [ch.eligible_identity_id])).rows[0];
    if (!row || row.status !== "active") { await audit(tx, row?.user_id ?? null, "auth.otp_refused", row?.user_id ?? null, { reason: "eligibility_withdrawn" }); return { kind: "refused" }; }
    const target = await provisionFromRegistry(tx, row, "email_otp");
    if (!target) return { kind: "refused" };
    await tx.query(`DELETE FROM otp_lockouts WHERE identity_key=$1`, [identityKey]);
    const session = await createSession(tx, target.accountId, "email_otp", input.userAgent);
    await audit(tx, target.userId, "auth.otp_sign_in", target.userId, { identityType: row.identity_type, firstSignIn: target.created });
    return { kind: "signed_in", session, userId: target.userId, role: target.role, needsCentre: target.needsCentre, onboarding: target.onboarding, firstSignIn: target.created };
  });
}

// ---------------------------------------------------------------- provisioning (shared with Google)

export interface ProvisionedTarget { accountId: string; userId: string; role: IdentityType; needsCentre: boolean; onboarding: boolean; created: boolean }

/**
 * Finds or creates the Mail2Go account for an ACTIVE registry record and links the two. An existing
 * account is reused only when it is compatible (same student number, never a student turned staff or the
 * reverse); anything else is refused and audited, never merged. Staff get the standard counter-staff
 * role once they choose a centre — never an administrator permission.
 */
export async function provisionFromRegistry(tx: PostgresTransactionContext, row: Pick<RegistryRow, "id" | "university_id" | "identity_type" | "identity_number" | "email" | "campus_id" | "user_id">, source: string): Promise<ProvisionedTarget | null> {
  const conflict = async (reason: string, userId: string | null = null) => { await audit(tx, null, "auth.provisioning_refused", userId, { reason, source, identityType: row.identity_type }); return null; };
  let userId = row.user_id, created = false;
  if (!userId) {
    const existing = (await tx.query<{ id: string; status: string; student_number: string | null; staff: boolean; linked: boolean }>(
      `SELECT u.id,u.status,sp.student_number,EXISTS (SELECT 1 FROM staff_profiles s WHERE s.user_id=u.id) AS staff,EXISTS (SELECT 1 FROM eligible_identities e WHERE e.user_id=u.id) AS linked
         FROM users u LEFT JOIN student_profiles sp ON sp.user_id=u.id WHERE u.email=$1 FOR UPDATE OF u`, [row.email])).rows[0];
    if (existing) {
      if (existing.linked) return conflict("account_linked_to_other_identity", existing.id);
      if (row.identity_type === "student" && (existing.staff || (existing.student_number && existing.student_number !== row.identity_number))) return conflict(existing.staff ? "staff_account_for_student_identity" : "student_number_mismatch", existing.id);
      if (row.identity_type === "staff" && existing.student_number) return conflict("student_account_for_staff_identity", existing.id);
      userId = existing.id;
    }
    if (row.identity_type === "student") {
      const taken = (await tx.query<{ user_id: string }>(`SELECT user_id FROM student_profiles WHERE student_number=$1`, [row.identity_number])).rows[0];
      if (taken && taken.user_id !== userId) return conflict("student_number_in_use", taken.user_id);
    }
    if (!userId) {
      userId = id("usr"); created = true;
      await tx.query(`INSERT INTO users (id,email,status) VALUES ($1,$2,'active')`, [userId, row.email]);
    }
    await tx.query(`UPDATE eligible_identities SET user_id=$2,updated_at=now() WHERE id=$1`, [row.id, userId]);
    await audit(tx, userId, "auth.identity_linked_to_registry", userId, { source, identityType: row.identity_type, created });
  }
  const user = (await tx.query<{ status: string }>(`SELECT status FROM users WHERE id=$1`, [userId])).rows[0];
  if (!user || user.status !== "active") return conflict("account_disabled", userId);
  let account = (await tx.query<{ id: string; disabled: boolean }>(`SELECT id,disabled FROM legacy_auth_accounts WHERE subject_id=$1`, [userId])).rows[0];
  if (account?.disabled) return conflict("account_disabled", userId);
  if (!account) {
    account = { id: id("acct"), disabled: false };
    // '!'-prefixed hashes never match a password: this account signs in by code, passkey or Google only.
    await tx.query(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ($1,$2,'!passwordless',$3,$4,false)`, [account.id, row.email, row.identity_type, userId]);
  }

  if (row.identity_type === "student") {
    await tx.query(`INSERT INTO student_profiles (user_id,student_number,current_status,identity_source,campus_id,onboarded_at) VALUES ($1,$2,'enrolled_registry',$4,$3,CASE WHEN $3::text IS NULL THEN NULL ELSE now() END) ON CONFLICT (user_id) DO NOTHING`, [userId, row.identity_number, row.campus_id, "eligibility_registry"]);
    if (row.campus_id && !(await tx.query(`SELECT 1 FROM campus_memberships WHERE user_id=$1 AND valid_from<=now() AND (valid_until IS NULL OR valid_until>now())`, [userId])).rows[0]) {
      await tx.query(`INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,$2,now())`, [userId, row.campus_id]);
      await tx.query(`UPDATE student_profiles SET campus_id=COALESCE(campus_id,$2),onboarded_at=COALESCE(onboarded_at,now()) WHERE user_id=$1`, [userId, row.campus_id]);
    }
    const onboarded = (await tx.query(`SELECT 1 FROM campus_memberships WHERE user_id=$1 AND valid_from<=now() AND (valid_until IS NULL OR valid_until>now())`, [userId])).rows[0];
    return { accountId: account.id, userId, role: "student", needsCentre: false, onboarding: !onboarded, created };
  }
  // Staff: an open access request from the old approval flow is no longer needed.
  await tx.query(`UPDATE staff_access_requests SET status='withdrawn',decided_at=now(),decision_note='superseded by the eligibility registry' WHERE user_id=$1 AND status='pending'`, [userId]);
  const centre = (await tx.query(`SELECT 1 FROM staff_profiles sp JOIN centre_memberships cm ON cm.user_id=sp.user_id AND cm.collection_centre_id=sp.collection_centre_id WHERE sp.user_id=$1 AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now())`, [userId])).rows[0];
  return { accountId: account.id, userId, role: "staff", needsCentre: !centre, onboarding: false, created };
}

// ---------------------------------------------------------------- staff centre selection

/** Centres an active registry staff member may operate at: the active centres of their university. */
export async function staffCentres(db: Pick<PostgresConnection, "query">, userId: string) {
  const uni = (await db.query<{ university_id: string }>(`SELECT university_id FROM eligible_identities WHERE user_id=$1 AND identity_type='staff' AND status='active'`, [userId])).rows[0];
  if (!uni) return null;
  const current = (await db.query<{ collection_centre_id: string }>(`SELECT collection_centre_id FROM staff_profiles WHERE user_id=$1`, [userId])).rows[0];
  const centres = (await db.query<{ id: string; name: string; campusName: string }>(`SELECT cc.id,cc.name,cp.name AS "campusName" FROM collection_centres cc JOIN campuses cp ON cp.id=cc.campus_id WHERE cp.university_id=$1 AND cc.active ORDER BY cp.name,cc.name`, [uni.university_id])).rows;
  return { centres, currentCentreId: current?.collection_centre_id ?? null };
}

/**
 * Explicit centre choice for registry staff. Grants the standard counter-staff role at that centre only;
 * an existing role (e.g. supervisor) is kept, and administrator permissions stay centre-scoped grants
 * that this never creates.
 */
export async function selectStaffCentre(db: PostgresConnection, userId: string, centreId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const centre = (await tx.query<{ campus_id: string }>(`SELECT cc.campus_id FROM collection_centres cc JOIN campuses cp ON cp.id=cc.campus_id JOIN eligible_identities ei ON ei.university_id=cp.university_id
      WHERE cc.id=$2 AND cc.active AND ei.user_id=$1 AND ei.identity_type='staff' AND ei.status='active'`, [userId, centreId])).rows[0];
    if (!centre) { await audit(tx, userId, "staff.centre_selection_refused", userId, { centreId }); return false; }
    if ((await tx.query(`SELECT 1 FROM student_profiles WHERE user_id=$1`, [userId])).rows[0]) return false;
    await tx.query(`INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ($1,'counter_staff',$2) ON CONFLICT (user_id) DO UPDATE SET collection_centre_id=EXCLUDED.collection_centre_id`, [userId, centreId]);
    if (!(await tx.query(`SELECT 1 FROM campus_memberships WHERE user_id=$1 AND campus_id=$2 AND valid_from<=now() AND (valid_until IS NULL OR valid_until>now())`, [userId, centre.campus_id])).rows[0]) await tx.query(`INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,$2,now())`, [userId, centre.campus_id]);
    if (!(await tx.query(`SELECT 1 FROM centre_memberships WHERE user_id=$1 AND collection_centre_id=$2 AND valid_from<=now() AND (valid_until IS NULL OR valid_until>now())`, [userId, centreId])).rows[0]) await tx.query(`INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ($1,$2,now())`, [userId, centreId]);
    await audit(tx, userId, "staff.centre_selected", userId, { centreId }, centreId);
    return true;
  });
}
