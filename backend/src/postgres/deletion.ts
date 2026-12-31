import { createHash, randomBytes } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { RetentionError, UNDER_LEGAL_HOLD } from "./retention";

/**
 * Permanent deletion (PostgreSQL): old records by category, and one person's data on request.
 *
 * Three things must agree before an old record goes: the operator allows deletion on the server
 * (UNIMAIL_RETENTION_DELETION), an administrator recorded a period with an approval reference, and the record
 * is closed and not under a legal hold. Parcels still waiting are never touched, however old they are.
 */

export type DeletionMode = "off" | "manual" | "automatic";
export const deletionMode = (env: NodeJS.ProcessEnv = process.env): DeletionMode => {
  const mode = env.UNIMAIL_RETENTION_DELETION?.trim();
  return mode === "manual" || mode === "automatic" ? mode : "off";
};

export const DELETABLE = ["collections", "returns", "notifications", "email_outbox", "operational_audit"] as const;
export type DeletableCategory = (typeof DELETABLE)[number];
export type DeletionCounts = Record<DeletableCategory, number>;

const BATCH = 200;
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const centreOf = (parcel: string) => `(SELECT hp.collection_centre_id FROM parcels hp WHERE hp.id=${parcel})`;
const studentOf = (parcel: string) => `(SELECT hp.student_user_id FROM parcels hp WHERE hp.id=${parcel})`;

const closedParcels = (status: "collected" | "returned") => `SELECT p.id FROM parcels p WHERE p.status='${status}' AND p.${status}_at < $1
  AND NOT EXISTS (SELECT 1 FROM return_cases rc WHERE rc.parcel_id=p.id AND rc.status IN ('review','authorized'))
  AND NOT EXISTS (SELECT 1 FROM parcel_claims pc WHERE pc.parcel_id=p.id AND pc.status IN ('invited','pending','more_info'))
  AND NOT ${UNDER_LEGAL_HOLD("p.id", "p.student_user_id", "p.collection_centre_id")}`;

/** What each category covers. $1 is the cut-off: only records that ended before it. */
const ELIGIBLE: Record<DeletableCategory, string> = {
  collections: closedParcels("collected"),
  returns: closedParcels("returned"),
  notifications: `SELECT n.id FROM notifications n WHERE n.created_at < $1
    AND NOT EXISTS (SELECT 1 FROM email_outbox o WHERE o.notification_id=n.id AND o.status IN ('pending','leased'))
    AND EXISTS (SELECT 1 FROM parcels p WHERE p.id=n.parcel_id AND p.status IN ('collected','returned'))
    AND NOT ${UNDER_LEGAL_HOLD("n.parcel_id", "n.student_user_id", centreOf("n.parcel_id"))}`,
  email_outbox: `SELECT o.id FROM email_outbox o LEFT JOIN notifications n ON n.id=o.notification_id WHERE o.created_at < $1 AND o.status NOT IN ('pending','leased')
    AND NOT ${UNDER_LEGAL_HOLD("n.parcel_id", "n.student_user_id", centreOf("n.parcel_id"))}
    AND NOT EXISTS (SELECT 1 FROM legal_holds lh JOIN users u ON u.id=lh.scope_id WHERE lh.scope_type='student' AND lh.released_at IS NULL AND lower(u.email::text)=lower(o.recipient))`,
  // Parcel events only. Sign-in, permission, retention and other security events are kept.
  operational_audit: `SELECT a.id FROM audit_events a WHERE a.entity_type='parcel' AND a.created_at < $1
    AND NOT EXISTS (SELECT 1 FROM parcels p WHERE p.id=a.entity_id AND p.status NOT IN ('collected','returned'))
    AND NOT ${UNDER_LEGAL_HOLD("a.entity_id", studentOf("a.entity_id"), "a.collection_centre_id")}`,
};

/** Every table that points at a parcel, in an order the foreign keys accept. */
const PARCEL_CHILDREN = [
  `DELETE FROM parcel_reminders WHERE parcel_id=ANY($1)`,
  `DELETE FROM email_outbox WHERE notification_id IN (SELECT id FROM notifications WHERE parcel_id=ANY($1))`,
  `DELETE FROM notifications WHERE parcel_id=ANY($1)`,
  `DELETE FROM handover_records WHERE parcel_id=ANY($1)`,
  `DELETE FROM proxy_requests WHERE parcel_id=ANY($1)`,
  `DELETE FROM shelf_search_attempts WHERE parcel_id=ANY($1)`,
  `DELETE FROM return_cases WHERE parcel_id=ANY($1)`,
  `DELETE FROM scheduled_action_keys WHERE parcel_id=ANY($1)`,
  `DELETE FROM parcel_claims WHERE parcel_id=ANY($1)`,
  `DELETE FROM pickup_credentials WHERE parcel_id=ANY($1)`,
  `DELETE FROM parcel_holds WHERE parcel_id=ANY($1)`,
  `DELETE FROM parcel_events WHERE parcel_id=ANY($1)`,
  `DELETE FROM parcels WHERE id=ANY($1)`,
];
const REMOVE: Record<DeletableCategory, string[]> = {
  collections: PARCEL_CHILDREN,
  returns: PARCEL_CHILDREN,
  notifications: [`UPDATE parcel_reminders SET notification_id=NULL WHERE notification_id=ANY($1)`, `DELETE FROM email_outbox WHERE notification_id=ANY($1)`, `DELETE FROM notifications WHERE id=ANY($1)`],
  email_outbox: [`DELETE FROM email_outbox WHERE id=ANY($1)`],
  operational_audit: [`DELETE FROM audit_events WHERE id=ANY($1)`],
};

type Tx = Pick<PostgresTransactionContext, "query">;
async function audit(tx: Tx, actorId: string | null, action: string, entityType: string, entityId: string | null, metadata: Record<string, unknown>) {
  const auditId = id("audit");
  await tx.query(`INSERT INTO audit_events (id,actor_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`, [auditId, actorId, action, entityType, entityId, JSON.stringify(metadata), createHash("sha256").update(`${auditId}:${action}:${entityId}`).digest("hex")]);
}

/** Approved periods only: a period without an approval reference deletes nothing. */
async function approvedCutoffs(db: Tx, now: Date) {
  const rows = (await db.query<{ category: DeletableCategory; retention_days: number }>(`SELECT category,retention_days FROM retention_policies WHERE retention_days IS NOT NULL AND length(trim(coalesce(approval_reference,'')))>=3`)).rows;
  return new Map(rows.filter((r) => DELETABLE.includes(r.category)).map((r) => [r.category, new Date(now.getTime() - r.retention_days * 864e5)]));
}

/** What a run would delete now, in the whole organisation. Changes nothing. */
export async function deletionPlan(db: Tx, now = new Date()): Promise<DeletionCounts> {
  const cutoffs = await approvedCutoffs(db, now);
  const out = {} as DeletionCounts;
  for (const category of DELETABLE) {
    const cutoff = cutoffs.get(category);
    out[category] = cutoff ? Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM (${ELIGIBLE[category]}) x`, [cutoff])).rows[0].n) : 0;
  }
  return out;
}

/**
 * Deletes in small transactions, each with its own audit entry, so an interruption leaves complete records
 * and a truthful log. `expected` is the preview the person confirmed: if it no longer matches, nothing goes.
 */
export async function runDeletion(db: PostgresConnection, actorId: string | null, options: { expected?: DeletionCounts; now?: Date } = {}): Promise<DeletionCounts> {
  const now = options.now ?? new Date();
  if (deletionMode() === "off") throw new RetentionError("FORBIDDEN", "Deletion is switched off on this server.");
  if (options.expected) {
    const plan = await deletionPlan(db, now);
    if (DELETABLE.some((c) => plan[c] !== options.expected![c])) throw new RetentionError("INVALID_TRANSITION", "The records have changed since the preview. Check the new numbers and confirm again.");
  }
  const done = Object.fromEntries(DELETABLE.map((c) => [c, 0])) as DeletionCounts;
  const runId = id("deletion");
  for (const category of DELETABLE) {
    for (;;) {
      const n = await db.transaction(async (tx) => {
        // One run at a time, and no hold can be placed between checking for holds and deleting.
        await tx.query(`SELECT pg_advisory_xact_lock(hashtext('mail2go_deletion'))`);
        await tx.query(`LOCK TABLE legal_holds, retention_policies IN SHARE MODE`);
        const cutoff = (await approvedCutoffs(tx, now)).get(category);
        if (!cutoff) return 0;
        const ids = (await tx.query<{ id: string }>(`${ELIGIBLE[category]} LIMIT ${BATCH}`, [cutoff])).rows.map((r) => r.id);
        if (!ids.length) return 0;
        for (const sql of REMOVE[category]) await tx.query(sql, [ids]);
        await audit(tx, actorId, "retention.records_deleted", "retention", runId, { category, count: ids.length, before: cutoff.toISOString(), startedBy: actorId ? "administrator" : "schedule_or_operator" });
        return ids.length;
      });
      done[category] += n;
      if (n < BATCH) break;
    }
  }
  return done;
}

// ------------------------------------------------------------------ one person

export interface ErasurePreview { userId: string; role: "member" | "staff"; closedParcels: number; blockedBy: string[] }

const PERSON = `SELECT u.id,u.email::text AS email,u.display_name,sp.student_number,sp.preferred_name,st.user_id AS staff_id,
    (SELECT count(*)::int FROM parcels p WHERE p.student_user_id=u.id AND p.status IN ('collected','returned')) AS closed,
    (SELECT count(*)::int FROM parcels p WHERE p.student_user_id=u.id AND p.status NOT IN ('collected','returned')) AS open,
    (SELECT count(*)::int FROM parcels p WHERE p.student_user_id=u.id AND ${UNDER_LEGAL_HOLD("p.id", "p.student_user_id", "p.collection_centre_id")}) AS held,
    EXISTS (SELECT 1 FROM legal_holds h WHERE h.released_at IS NULL AND h.scope_type='student' AND h.scope_id=u.id) AS person_held,
    EXISTS (SELECT 1 FROM centre_memberships cm WHERE cm.user_id=u.id AND (cm.valid_until IS NULL OR cm.valid_until>now())) AS works
  FROM users u LEFT JOIN student_profiles sp ON sp.user_id=u.id LEFT JOIN staff_profiles st ON st.user_id=u.id WHERE lower(u.email::text)=lower($1) AND u.status<>'erased'`;
interface Person { id: string; email: string; display_name: string | null; student_number: string | null; preferred_name: string | null; staff_id: string | null; closed: number; open: number; held: number; person_held: boolean; works: boolean }

const blockers = (p: Person) => [
  p.open > 0 && `${p.open} parcel(s) still waiting or on hold: hand over, return or reassign them first`,
  (p.person_held || p.held > 0) && "a legal hold covers this person or one of their parcels",
  p.works && "they still have staff access: revoke it first",
].filter((x): x is string => !!x);

export async function erasurePreview(db: Tx, email: string): Promise<ErasurePreview> {
  const p = (await db.query<Person>(PERSON, [email.trim()])).rows[0];
  if (!p) throw new RetentionError("NOT_FOUND", "Nobody has that email address.");
  return { userId: p.id, role: p.staff_id ? "staff" : "member", closedParcels: p.closed, blockedBy: blockers(p) };
}

/**
 * Erases one person. The parcels they collected stay for the statistics and the audit trail, without a name,
 * notes or contact details; the account becomes an empty placeholder that cannot sign in.
 * Not covered, because nothing links them: a name typed on somebody else's parcel, and backups.
 */
export async function erasePerson(db: PostgresConnection, actorId: string | null, email: string, expectedUserId?: string): Promise<{ userId: string }> {
  return db.transaction(async (tx) => {
    await tx.query(`LOCK TABLE legal_holds IN SHARE MODE`);
    await tx.query(`SELECT 1 FROM users WHERE lower(email::text)=lower($1) FOR UPDATE`, [email.trim()]);
    const p = (await tx.query<Person>(PERSON, [email.trim()])).rows[0];
    if (!p || (expectedUserId && p.id !== expectedUserId)) throw new RetentionError("NOT_FOUND", "Nobody has that email address.");
    if (p.id === actorId) throw new RetentionError("FORBIDDEN", "You can't erase your own account.");
    const blocked = blockers(p);
    if (blocked.length) throw new RetentionError("INVALID_TRANSITION", `Not erased: ${blocked.join("; ")}.`);
    const run = (sql: string, ...more: unknown[]) => tx.query(sql, [p.id, ...more]);
    const accounts = `(SELECT id FROM legacy_auth_accounts WHERE subject_id=$1)`;

    // Messages first: the outbox points at notifications and sign-in codes.
    await run(`UPDATE parcel_reminders SET notification_id=NULL WHERE notification_id IN (SELECT id FROM notifications WHERE student_user_id=$1)`);
    await run(`DELETE FROM email_outbox WHERE lower(recipient)=lower($2) OR notification_id IN (SELECT id FROM notifications WHERE student_user_id=$1)
      OR otp_challenge_id IN (SELECT c.id FROM otp_challenges c LEFT JOIN eligible_identities e ON e.id=c.eligible_identity_id WHERE c.user_id=$1 OR c.email=$2 OR e.user_id=$1)`, p.email);
    await run(`DELETE FROM notifications WHERE student_user_id=$1`);
    await run(`DELETE FROM otp_challenges c WHERE c.user_id=$1 OR c.email=$2 OR c.eligible_identity_id IN (SELECT id FROM eligible_identities WHERE user_id=$1 OR email=$2)`, p.email);
    await run(`DELETE FROM eligible_identities WHERE user_id=$1 OR email=$2`, p.email);
    await run(`DELETE FROM email_verifications WHERE user_id=$1 OR email=$2`, p.email);
    // Parcels keep their history without the person.
    await run(`UPDATE handover_records SET proxy_name=NULL,proxy_authorization_ref=NULL,verification=NULL WHERE student_user_id=$1`);
    await run(`DELETE FROM proxy_requests WHERE student_user_id=$1`);
    await run(`DELETE FROM parcel_claims WHERE student_user_id=$1`);
    await run(`DELETE FROM delivery_references WHERE user_id=$1`);
    await run(`UPDATE shelf_search_attempts SET note=NULL WHERE parcel_id IN (SELECT id FROM parcels WHERE student_user_id=$1)`);
    await run(`UPDATE parcel_holds SET note=NULL WHERE parcel_id IN (SELECT id FROM parcels WHERE student_user_id=$1)`);
    await run(`UPDATE return_cases SET reason='[erased]',cancel_reason=NULL WHERE parcel_id IN (SELECT id FROM parcels WHERE student_user_id=$1)`);
    await run(`UPDATE parcels SET label_name='[erased]',notes=NULL,hold_note=NULL,hold_reason=NULL WHERE student_user_id=$1`);
    // Free-form log details that mention them. The entry itself, its time and its action stay.
    const words = [p.email, p.student_number, p.display_name, p.preferred_name].filter((w): w is string => !!w && w.trim().length >= 3);
    for (const table of ["audit_events", "parcel_events"]) await tx.query(`UPDATE ${table} SET metadata='{"erased":true}'::jsonb WHERE metadata IS NOT NULL AND EXISTS (SELECT 1 FROM unnest($1::text[]) w WHERE metadata::text ~* ('(^|[^[:alnum:]])' || regexp_replace(w,'([^[:alnum:][:space:]])','\\\\\\1','g') || '($|[^[:alnum:]])'))`, [words]);
    // The account and everything that proves who it was.
    await run(`DELETE FROM legacy_auth_sessions WHERE account_id IN ${accounts}`);
    await run(`DELETE FROM postgres_password_reset_tokens WHERE account_id IN ${accounts}`);
    await run(`DELETE FROM legacy_auth_accounts WHERE subject_id=$1`);
    for (const table of ["sessions", "webauthn_credentials", "webauthn_challenges", "account_recovery_requests", "staff_access_requests", "identity_provider_accounts", "student_profiles", "staff_profiles", "campus_memberships", "centre_memberships", "user_roles", "permission_grants"]) await run(`DELETE FROM ${table} WHERE user_id=$1`);
    await run(`UPDATE users SET email=$2,display_name=NULL,identity_subject=NULL,status='erased',updated_at=now() WHERE id=$1`, `${id("erased")}@erased.invalid`);
    await audit(tx, actorId, "person.erased", "identity", p.id, { closedParcels: p.closed, requestedBy: actorId ? "administrator" : "operator" });
    return { userId: p.id };
  });
}

// ------------------------------------------------------------------ housekeeping

/** Technical leftovers nobody can use any more. Always on: these are not records of what happened to a parcel. */
export async function housekeeping(db: Tx): Promise<number> {
  let removed = 0;
  for (const sql of [
    `DELETE FROM legacy_auth_sessions WHERE expires_at < now() - interval '1 day'`,
    `DELETE FROM postgres_password_reset_tokens WHERE expires_at < now() - interval '30 days'`,
    `DELETE FROM email_verifications WHERE expires_at < now() - interval '30 days'`,
    `DELETE FROM webauthn_challenges WHERE expires_at < now() - interval '1 day'`,
    `DELETE FROM oidc_pending_logins WHERE created_at < now() - interval '1 day'`,
    `DELETE FROM otp_request_events WHERE at < now() - interval '30 days'`,
    `DELETE FROM otp_challenges c WHERE c.expires_at < now() - interval '30 days' AND NOT EXISTS (SELECT 1 FROM email_outbox o WHERE o.otp_challenge_id=c.id)`,
    `DELETE FROM rate_limit_counters WHERE window_start < (extract(epoch FROM now() - interval '2 days') * 1000)::bigint`,
  ]) removed += (await db.query(`WITH gone AS (${sql} RETURNING 1) SELECT count(*)::int AS n FROM gone`)).rows[0].n as number;
  return removed;
}
