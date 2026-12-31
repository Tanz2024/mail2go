import { terms } from "../../../frontend/src/lib/organization";
import { config } from "../config";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";

export interface AuthenticatedIdentity { userId: string; accountId: string; role: "student" | "staff"; }
export interface AuthorizationContext extends AuthenticatedIdentity { campusId: string; collectionCentreId?: string; verified: true; }
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;

function verifyScrypt(password: string, stored: string) {
  const [, salt, hex] = stored.split(":");
  if (!salt || !hex) return false;
  try { const expected = Buffer.from(hex, "hex"); const actual = scryptSync(password, salt, expected.length); return expected.length === actual.length && timingSafeEqual(expected, actual); } catch { return false; }
}
/** Same scrypt cost as a real account, for sign-ins that have no usable password hash to check. */
const DECOY_HASH = `scrypt:${randomBytes(16).toString("hex")}:${"0".repeat(128)}`;
const checkable = (stored: string | undefined): stored is string => { const [, salt, hex] = (stored ?? "").split(":"); return !!salt && !!hex; };

/** A refused sign-in. `role` is set only when the password was correct, so it never helps an unauthenticated caller. */
export class SignInRefused extends Error {
  constructor(message: string, readonly role?: "student" | "staff") { super(message); }
}

async function audit(tx: PostgresTransactionContext, actorId: string | null, action: string, metadata: Record<string, unknown> = {}) { await tx.query(`INSERT INTO audit_events (id,actor_id,action,entity_type,metadata,event_hash) VALUES ($1,$2,$3,'authentication',$4::jsonb,$5)`, [id("audit"), actorId, action, JSON.stringify(metadata), hash(`${id("event")}:${action}`)]); }

/**
 * Password sign-in. Refusals are committed to the audit log before the caller sees them (throwing inside
 * the transaction would roll the record back), and unknown, disabled and passwordless accounts take as
 * long as a wrong password, so neither the answer nor its timing tells whether an account exists.
 */
export async function authenticatePassword(db: PostgresConnection, email: string, password: string, expectedRole?: "student" | "staff"): Promise<{ identity: AuthenticatedIdentity; token: string; expiresAt: Date }> {
  const token = secret();
  const outcome = await db.transaction(async (tx) => {
    const result = await tx.query<{ account_id: string; user_id: string; password_hash: string; disabled: boolean; role: string; user_status: string }>(`SELECT la.id AS account_id,u.id AS user_id,u.status AS user_status,la.password_hash,la.disabled,CASE WHEN EXISTS (SELECT 1 FROM student_profiles sp WHERE sp.user_id=u.id) THEN 'student' ELSE 'staff' END AS role FROM legacy_auth_accounts la JOIN users u ON u.id=la.subject_id WHERE lower(la.email)=lower($1) FOR UPDATE`, [email.trim()]);
    const row = result.rows[0];
    const usable = checkable(row?.password_hash);
    const matches = verifyScrypt(password, usable ? row.password_hash : DECOY_HASH);
    if (!row || !usable || row.disabled || row.user_status !== "active" || !matches) {
      const reason = !row ? "unknown_account" : row.disabled || row.user_status !== "active" ? "account_disabled" : !usable ? "no_password" : "wrong_password";
      // The typed address is never stored: people sometimes type a password there.
      await audit(tx, null, "auth.login_rejected", { reason, ...(row ? { accountId: row.account_id } : {}) });
      return new SignInRefused("Invalid credentials.");
    }
    if (row.role !== "student" && row.role !== "staff") return new SignInRefused("Account role is not authorized.");
    if (expectedRole && row.role !== expectedRole) {
      await audit(tx, row.user_id, "auth.login_role_refused", { accountId: row.account_id, role: row.role, expectedRole });
      return new SignInRefused("Account belongs to the other sign-in area.", row.role);
    }
    const expiresAt = new Date(Date.now() + config.sessionTtlMs);
    await tx.query(`INSERT INTO legacy_auth_sessions (token_hash,account_id,created_at,expires_at) VALUES ($1,$2,now(),$3)`, [hash(token), row.account_id, expiresAt]);
    await audit(tx, row.user_id, "auth.login_succeeded");
    return { identity: { userId: row.user_id, accountId: row.account_id, role: row.role as "student" | "staff" }, token, expiresAt };
  });
  if (outcome instanceof SignInRefused) throw outcome;
  return outcome;
}

export async function resolveSession(db: PostgresConnection, token: string, now = new Date()): Promise<AuthenticatedIdentity> {
  const result = await db.query<{ user_id: string; account_id: string; role: string; last_seen_at: Date | null; staff: boolean }>(`SELECT la.id AS account_id,u.id AS user_id,CASE WHEN sp.user_id IS NOT NULL THEN 'student' ELSE 'staff' END AS role,s.last_seen_at,(sp.user_id IS NULL) AS staff FROM legacy_auth_sessions s JOIN legacy_auth_accounts la ON la.id=s.account_id JOIN users u ON u.id=la.subject_id LEFT JOIN student_profiles sp ON sp.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>$2 AND la.disabled=false AND u.status='active' AND NOT EXISTS (SELECT 1 FROM eligible_identities ei WHERE ei.user_id=u.id AND ei.status<>'active')`, [hash(token), now]);
  const row = result.rows[0];
  if (!row || (row.role !== "student" && row.role !== "staff")) throw new Error("Session is invalid or expired.");
  // A registry record that is no longer active (migration 0012) ends every session at once, above.
  // Mail2Go ID: inactivity limit by role (absolute lifetime is unchanged). Throttled last-seen updates.
  if (config.id.enabled && row.last_seen_at) {
    const idleMs = (row.staff ? config.id.idleMinutes.staff : config.id.idleMinutes.student) * 60_000;
    const seen = new Date(row.last_seen_at).getTime();
    if (now.getTime() - seen > idleMs) { await db.query(`DELETE FROM legacy_auth_sessions WHERE token_hash=$1`, [hash(token)]); throw new Error("Session expired after inactivity."); }
    if (now.getTime() - seen > 60_000) await db.query(`UPDATE legacy_auth_sessions SET last_seen_at=$2 WHERE token_hash=$1`, [hash(token), now]);
  }
  return { userId: row.user_id, accountId: row.account_id, role: row.role as "student" | "staff" };
}

export async function revokeSession(db: PostgresConnection, token: string): Promise<void> { await db.query(`DELETE FROM legacy_auth_sessions WHERE token_hash=$1`, [hash(token)]); }

export async function resolveAuthorizationContext(db: PostgresConnection, identity: AuthenticatedIdentity, requestedCentre?: string): Promise<AuthorizationContext> {
  if (identity.role === "student") { const result = await db.query<{ campus_id: string }>(`SELECT cm.campus_id FROM campus_memberships cm JOIN users u ON u.id=cm.user_id WHERE cm.user_id=$1 AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now()) AND u.status='active'`, [identity.userId]); if (!result.rows[0]) throw new Error(terms("Student has no active campus membership.")); return { ...identity, campusId: result.rows[0].campus_id, verified: true }; }
  const result = await db.query<{ campus_id: string; collection_centre_id: string }>(`SELECT c.campus_id,sp.collection_centre_id FROM staff_profiles sp JOIN users u ON u.id=sp.user_id JOIN collection_centres c ON c.id=sp.collection_centre_id JOIN centre_memberships cm ON cm.user_id=sp.user_id AND cm.collection_centre_id=sp.collection_centre_id WHERE sp.user_id=$1 AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now()) AND u.status='active'`, [identity.userId]);
  const row = result.rows[0]; if (!row || (requestedCentre && requestedCentre !== row.collection_centre_id)) throw new Error("Staff scope is not authorized."); return { ...identity, campusId: row.campus_id, collectionCentreId: row.collection_centre_id, verified: true };
}

export async function requestPasswordReset(db: PostgresConnection, email: string, expiresAt: Date): Promise<string | null> { const token = secret(); return db.transaction(async (tx) => { const result = await tx.query<{ id: string; subject_id: string }>(`SELECT id,subject_id FROM legacy_auth_accounts WHERE lower(email)=lower($1) FOR UPDATE`, [email.trim()]); if (!result.rows[0]) return null; await tx.query(`UPDATE postgres_password_reset_tokens SET used_at=now() WHERE account_id=$1 AND used_at IS NULL`, [result.rows[0].id]); await tx.query(`INSERT INTO postgres_password_reset_tokens (id,account_id,token_hash,expires_at) VALUES ($1,$2,$3,$4)`, [id("reset"), result.rows[0].id, hash(token), expiresAt]); await audit(tx, result.rows[0].subject_id, "auth.password_reset_requested"); return token; }); }

export async function consumePasswordReset(db: PostgresConnection, token: string, passwordHash: string, now = new Date()): Promise<void> { await db.transaction(async (tx) => { const result = await tx.query<{ id: string; account_id: string; subject_id: string }>(`UPDATE postgres_password_reset_tokens SET used_at=$2 WHERE token_hash=$1 AND used_at IS NULL AND expires_at>$2 RETURNING id,account_id`, [hash(token), now]); if (!result.rows[0]) throw new Error("Reset token is invalid or expired."); const account = await tx.query<{ subject_id: string }>(`SELECT subject_id FROM legacy_auth_accounts WHERE id=$1 AND disabled=false FOR UPDATE`, [result.rows[0].account_id]); if (!account.rows[0]) throw new Error("Account is disabled."); await tx.query(`UPDATE legacy_auth_accounts SET password_hash=$2 WHERE id=$1`, [result.rows[0].account_id, passwordHash]); await tx.query(`DELETE FROM legacy_auth_sessions WHERE account_id=$1`, [result.rows[0].account_id]); await audit(tx, account.rows[0].subject_id, "auth.password_reset_completed"); }); }

export async function linkOidcIdentity(db: PostgresConnection, issuer: string, subject: string, userId: string): Promise<void> { if (!issuer || !subject || !userId) throw new Error("Verified OIDC issuer, subject and user are required."); await db.transaction(async (tx) => { const user = await tx.query<{ id: string; status: string }>(`SELECT id,status FROM users WHERE id=$1 FOR UPDATE`, [userId]); if (!user.rows[0] || user.rows[0].status !== "active") throw new Error("OIDC identity target is not active."); const existing = await tx.query<{ user_id: string }>(`SELECT user_id FROM identity_provider_accounts WHERE issuer=$1 AND subject=$2`, [issuer, subject]); if (existing.rows[0] && existing.rows[0].user_id !== userId) throw new Error("OIDC identity is already linked to another user."); await tx.query(`INSERT INTO identity_provider_accounts (id,user_id,issuer,subject) VALUES ($1,$2,$3,$4) ON CONFLICT (issuer,subject) DO NOTHING`, [id("idp"), userId, issuer, subject]); await audit(tx, userId, "auth.oidc_linked", { issuer }); }); }
