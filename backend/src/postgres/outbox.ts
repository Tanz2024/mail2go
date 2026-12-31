import { terms } from "../../../frontend/src/lib/organization";
import { randomBytes } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { OTP_PLACEHOLDER, openOtp } from "../otp-crypto";

export interface OutboxMessage { id: string; notificationId: string; idempotencyKey: string; recipient: string; subject: string; body: string; /** HTML alternative (0009+); null for plain-text-only rows. */ html?: string | null; attempts: number; /** Sign-in code rows (0012): sealed code and its challenge. */ secret?: string | null; otpChallengeId?: string | null; }
/** Returned by a transport that deliberately did not hand the message to any provider (disabled / log-only). */
export interface NotDelivered { delivered: false; code: "TRANSPORT_DISABLED" | "LOG_ONLY"; }
export interface MailTransport { send(message: Pick<OutboxMessage, "id" | "recipient" | "subject" | "body" | "html">): Promise<void | NotDelivered>; close?(): Promise<void>; }
export interface OutboxConfig { maxAttempts?: number; leaseMs?: number; baseRetryMs?: number; }
/** Outbox rows carrying a single-use account link (activation/reset) use this idempotency-key prefix. */
export const ACCOUNT_LINK_KEY_PREFIX = "account-link:";
export const ACCOUNT_LINK_SCRUBBED_BODY = terms("[Mail2Go account link removed from the outbox]");
// Once a message is sent or fails for good the raw account link is no longer needed in the database.
const SCRUB_LINK = `body=CASE WHEN idempotency_key LIKE '${ACCOUNT_LINK_KEY_PREFIX}%' THEN '${ACCOUNT_LINK_SCRUBBED_BODY}' ELSE body END,secret_ciphertext=NULL`;
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const lease = () => randomBytes(24).toString("base64url");
const safeError = (error: unknown) => ({ code: error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code).slice(0, 64) : "DELIVERY_FAILED", message: error instanceof Error ? error.message.replace(/(?:password|token|secret|authorization|connectionString)[^\s]*/gi, "[redacted]").slice(0, 240) : "Delivery failed" });

export async function enqueueNotification(tx: PostgresTransactionContext, input: { notificationId: string; idempotencyKey: string; recipient: string; subject: string; body: string }): Promise<void> {
  if (/password[-_ ]?reset|reset[-_ ]?token/i.test(input.subject + " " + input.body)) throw new Error("Password-reset delivery is not supported by this outbox.");
  await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,$2,$3,$4,$5,'pending',0,now(),$6,now()) ON CONFLICT DO NOTHING`, [id("outbox"), input.notificationId, input.recipient, input.subject, input.body, input.idempotencyKey]);
}

export async function withNotification<T>(db: PostgresConnection, work: (tx: PostgresTransactionContext) => Promise<T>, notification: { id: string; studentUserId: string; parcelId: string; kind: string; title: string; message: string; recipient: string; subject: string; body: string; idempotencyKey: string }): Promise<T> {
  return db.transaction(async (tx) => { await tx.query(`INSERT INTO notifications (id,student_user_id,parcel_id,kind,title,message,created_at) VALUES ($1,$2,$3,$4,$5,$6,now())`, [notification.id, notification.studentUserId, notification.parcelId, notification.kind, notification.title, notification.message]); await enqueueNotification(tx, { ...notification, notificationId: notification.id }); return work(tx); });
}

export class PostgresOutboxWorker {
  private stopping = false;
  private readonly config: Required<OutboxConfig>;
  constructor(private readonly db: PostgresConnection, private readonly transport: MailTransport, config: OutboxConfig = {}) { this.config = { maxAttempts: config.maxAttempts ?? 5, leaseMs: config.leaseMs ?? 60_000, baseRetryMs: config.baseRetryMs ?? 5_000 }; }
  async processOne(): Promise<boolean> {
    if (this.stopping) return false;
    const token = lease();
    const claimed = await this.db.transaction(async (tx) => { const result = await tx.query<OutboxMessage>(`WITH candidate AS (SELECT id FROM email_outbox WHERE status IN ('pending','failed') AND attempts < $1 AND (next_attempt_at IS NULL OR next_attempt_at<=now()) AND (lease_expires_at IS NULL OR lease_expires_at<=now()) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE email_outbox o SET status='leased',lease_token=$2,lease_expires_at=now()+($3 * interval '1 millisecond'),attempts=o.attempts+1 FROM candidate WHERE o.id=candidate.id RETURNING o.id,o.notification_id AS "notificationId",o.idempotency_key AS "idempotencyKey",o.recipient,o.subject,o.body,o.html_body AS html,o.attempts,o.secret_ciphertext AS secret,o.otp_challenge_id AS "otpChallengeId"`, [this.config.maxAttempts, token, this.config.leaseMs]); return result.rows[0]; });
    if (!claimed) return false;
    if (claimed.notificationId) {
      // Final check at the delivery boundary: the parcel must still belong to the student this email was
      // written for, at the same address, and a Ready/reminder email needs a parcel that is still Ready.
      // A correction that cancelled this row while it was leased also stops it here.
      const current = (await this.db.query<{ ok: boolean }>(`SELECT (e.status='leased' AND e.lease_token=$2 AND p.student_user_id IS NOT DISTINCT FROM n.student_user_id AND lower(u.email)=lower(e.recipient)
            AND (n.kind NOT IN ('ready','reminder') OR p.status='ready')) AS ok
          FROM email_outbox e JOIN notifications n ON n.id=e.notification_id JOIN parcels p ON p.id=n.parcel_id JOIN users u ON u.id=n.student_user_id WHERE e.id=$1`, [claimed.id, token])).rows[0];
      if (!current?.ok) {
        await this.db.query(`UPDATE email_outbox SET status='cancelled',${SCRUB_LINK},html_body=NULL,next_attempt_at=NULL,lease_token=NULL,lease_expires_at=NULL,last_error='obsolete at delivery',last_error_code='obsolete_at_delivery' WHERE id=$1 AND (lease_token=$2 OR status='cancelled')`, [claimed.id, token]);
        return true;
      }
    }
    let outgoing: Pick<OutboxMessage, "id" | "recipient" | "subject" | "body" | "html"> = claimed;
    if (claimed.otpChallengeId) {
      // A sign-in code is sent only while its challenge can still be used; the code exists in clear only here.
      const live = (await this.db.query(`SELECT 1 FROM otp_challenges WHERE id=$1 AND consumed_at IS NULL AND superseded_at IS NULL AND expires_at>now()`, [claimed.otpChallengeId])).rows[0];
      let code: string | null = null;
      try { code = live && claimed.secret ? openOtp(claimed.secret, claimed.otpChallengeId) : null; } catch { code = null; }
      if (!code) { await this.db.query(`UPDATE email_outbox SET status='cancelled',secret_ciphertext=NULL,lease_token=NULL,lease_expires_at=NULL,next_attempt_at=NULL,last_error_code=$3 WHERE id=$1 AND lease_token=$2`, [claimed.id, token, live ? "OTP_UNREADABLE" : "OTP_NO_LONGER_VALID"]); return true; }
      outgoing = { id: claimed.id, recipient: claimed.recipient, subject: claimed.subject, body: claimed.body.split(OTP_PLACEHOLDER).join(code), html: claimed.html?.split(OTP_PLACEHOLDER).join(code) ?? null };
    }
    try {
      const result = await this.transport.send(outgoing);
      // Never record "sent" for mail no provider accepted: it is final as not_sent (stale if retried later).
      if (result && result.delivered === false) { await this.db.query(`UPDATE email_outbox SET status='not_sent',${SCRUB_LINK},sent_at=NULL,lease_token=NULL,lease_expires_at=NULL,next_attempt_at=NULL,last_error=$3,last_error_code=$3 WHERE id=$1 AND status='leased' AND lease_token=$2`, [claimed.id, token, result.code]); return true; }
      await this.db.query(`UPDATE email_outbox SET status='sent',sent_at=now(),${SCRUB_LINK},lease_token=NULL,lease_expires_at=NULL,last_error=NULL,last_error_code=NULL WHERE id=$1 AND status='leased' AND lease_token=$2`, [claimed.id, token]); }
    catch (error) { const safe = safeError(error); const terminal = claimed.attempts >= this.config.maxAttempts; await this.db.query(`UPDATE email_outbox SET status=$3,${terminal ? `${SCRUB_LINK},` : ""}last_error=$4,last_error_code=$5,next_attempt_at=$6,lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND status='leased' AND lease_token=$2`, [claimed.id, token, terminal ? 'failed' : 'pending', safe.message, safe.code, terminal ? null : new Date(Date.now() + this.config.baseRetryMs * 2 ** Math.max(0, claimed.attempts - 1))]); }
    return true;
  }
  stop() { this.stopping = true; }
  async close() { this.stop(); await this.transport.close?.(); await this.db.close(); }
}
