import { terms, tt } from "../../../frontend/src/lib/organization";
import { createHash, randomBytes } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { assignRecipientLocked, lockedParcel, SHIPMENT_RECORD_TYPES, type TrustedScope } from "./parcel-workflows";
import { exactNameCandidates, normalizeTracking, trackingHash } from "./delivery";
import { UNDER_LEGAL_HOLD } from "./retention";


/**
 * "Claim my parcel" for parcels that arrived without a usable identifier (migration 0013).
 *
 * - A signed-in student submits a tracking number plus their own shipment/order record. The reply is the
 *   same whether or not a parcel with that tracking number exists, so claims can't be used to discover
 *   parcels; the tracking number is stored only as a hash (+ last 4 characters for the student's list).
 * - Staff of the parcel's centre review claims linked to a parcel. Approval re-uses the normal recipient
 *   assignment (evidence check, eligibility, and supervisor-only for a parcel that already has a
 *   recipient), so a claim can never bypass those rules; it never marks a parcel Ready.
 * - Competing claims for one parcel need a supervisor; approving one closes the others.
 * - The evidence note is purged after the retention period (EVIDENCE_RETENTION_DAYS after a decision).
 */

export const EVIDENCE_RETENTION_DAYS = 90;
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
export const CLAIM_RECEIVED = "Thanks — your claim has been received. Parcel-centre staff will check it against your shipment record. You'll see its status here, and we'll email you when there's a decision.";
export const CONFIRMATION_SENT = terms("The confirmation request was queued for the student's verified university email.");

async function audit(tx: PostgresTransactionContext, actorId: string, action: string, claimId: string, metadata: Record<string, unknown>, centreId: string | null = null) {
  await tx.query(`INSERT INTO audit_events (id,actor_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,$2,$3,$4,'parcel_claim',$5,$6::jsonb,$7)`, [id("audit"), actorId, centreId, action, claimId, JSON.stringify(metadata), sha(id("event"))]);
}

/** Decision emails carry no parcel details beyond the last 4 tracking characters the student typed. */
async function queueClaimEmail(tx: PostgresTransactionContext, claimId: string, studentUserId: string, last4: string, status: string, note: string | null) {
  const u = (await tx.query<{ email: string; name: string | null }>(`SELECT email,display_name AS name FROM users WHERE id=$1 AND status='active'`, [studentUserId])).rows[0];
  if (!u) return;
  const what = status === "approved" ? terms("was approved. The parcel is now on your Mail2Go account; we'll tell you when it's ready to collect.") : status === "more_info" ? terms("needs more information. Open Mail2Go to see what's needed.") : "was not approved. If you think this is a mistake, contact your parcel centre.";
  const body = tt`Hello ${u.name || "there"},\n\nYour Mail2Go parcel claim (tracking ending ${last4}) ${what}${note ? `\n\nNote from the parcel centre: ${note}` : ""}\n\nMail2Go Parcel Services`;
  await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,kind,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,NULL,$2,$3,$4,'claim','pending',0,now(),$5,now()) ON CONFLICT DO NOTHING`,
    [id("outbox"), u.email, terms("Mail2Go — Update on your parcel claim"), body, `claim:${claimId}:${status}`]);
}

/** Explicit staff action for a single exact-name candidate. This creates no ownership. */
export async function sendNameConfirmation(db: PostgresConnection, context: TrustedScope, parcelId: string, candidateId: string) {
  if (context.role !== "staff" || !context.collectionCentreId) throw new Error("Authorized staff context is required.");
  return db.transaction(async (tx) => {
    const parcel = await lockedParcel(tx, parcelId);
    if (parcel.collection_centre_id !== context.collectionCentreId) throw new Error("This parcel is outside your collection centre.");
    if (parcel.student_user_id || !["received", "on_hold"].includes(parcel.status)) throw new Error("Confirmation is only available for an unmatched parcel.");
    const candidate = (await tx.query<{ email: string; name: string | null }>(`SELECT u.email,u.display_name AS name FROM users u JOIN student_profiles sp ON sp.user_id=u.id JOIN campus_memberships cm ON cm.user_id=u.id AND cm.campus_id=$2 AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now()) WHERE u.id=$1 AND u.status='active' AND NOT EXISTS (SELECT 1 FROM eligible_identities ei WHERE ei.user_id=u.id AND ei.status<>'active')`, [candidateId, parcel.campus_id])).rows[0];
    if (!candidate) throw new Error(terms("The candidate is no longer active or eligible at this campus."));
    // The candidate must be the ONLY eligible student at this campus with the label's exact name.
    const label = (await tx.query<{ label_name: string }>(`SELECT label_name FROM parcels WHERE id=$1`, [parcelId])).rows[0]?.label_name ?? "";
    const matches = await exactNameCandidates(tx, parcel.campus_id, label);
    if (matches.length !== 1 || matches[0].id !== candidateId) throw new Error("This candidate is not the single exact-name match for the parcel.");
    const open = (await tx.query<{ id: string }>(`SELECT id FROM parcel_claims WHERE parcel_id=$1 AND student_user_id=$2 AND status IN ('invited','pending','more_info') FOR UPDATE`, [parcelId, candidateId])).rows[0];
    if (open) return { claimId: open.id, status: "already_queued" as const };
    const claimId = id("claim");
    const tracking = normalizeTracking(parcel.tracking_number);
    const trackingLast4 = tracking.slice(-4);
    await tx.query(`INSERT INTO parcel_claims (id,student_user_id,campus_id,parcel_id,tracking_hash,tracking_last4,courier,evidence_type,evidence_reference_hash,status,invited_at) VALUES ($1,$2,$3,$4,$5,$6,NULL,'courier_email',$7,'invited',now())`, [claimId, candidateId, parcel.campus_id, parcelId, trackingHash(tracking), trackingLast4, sha(`invitation:${claimId}`)]);
    const subject = terms("Mail2Go — Please confirm whether you are expecting a parcel");
    const body = tt`Hello ${candidate.name || "there"},\n\nA parcel addressed to your name has been received at your university parcel collection centre. We have not yet confirmed that it belongs to you.\n\nSign in to Mail2Go to provide your shipment details. If this is not your parcel, choose Not Mine or ignore this request. Please do not visit until you receive a separate Ready for Collection notification.\n\nMail2Go Parcel Services`;
    await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,kind,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,NULL,$2,$3,$4,'confirmation','pending',0,now(),$5,now()) ON CONFLICT DO NOTHING`, [id("outbox"), candidate.email, subject, body, `claim-confirmation:${claimId}`]);
    await audit(tx, context.actorId, "claim.confirmation_invited", claimId, { parcelId, candidateId }, parcel.collection_centre_id);
    return { claimId, status: "queued" as const, message: CONFIRMATION_SENT };
  });
}

export interface ClaimInput { trackingNumber: string; courier?: string; evidenceType: string; evidenceReference: string; note?: string }

/** Student submits a claim. Same reply whether or not a matching parcel exists; duplicates are idempotent. */
export async function submitClaim(db: PostgresConnection, studentUserId: string, campusId: string, input: ClaimInput) {
  const tracking = normalizeTracking(input.trackingNumber);
  if (tracking.length < 6 || tracking.length > 40) throw new Error("Enter the courier tracking number from your order (6–40 letters and digits).");
  if (!(SHIPMENT_RECORD_TYPES as readonly string[]).includes(input.evidenceType)) throw new Error("Choose where your shipment record comes from.");
  const ref = input.evidenceReference.trim();
  if (ref.length < 4 || ref.length > 80) throw new Error("Enter your order or shipment reference (4–80 characters).");
  const note = input.note?.trim().slice(0, 500) || null;
  return db.transaction(async (tx) => {
    const h = trackingHash(tracking);
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 13))`, [`claim:${studentUserId}:${h}`]);
    const open = (await tx.query<{ id: string }>(`SELECT id FROM parcel_claims WHERE student_user_id=$1 AND tracking_hash=$2 AND status IN ('invited','pending','more_info')`, [studentUserId, h])).rows[0];
    if (open) {
      // A resubmission (e.g. after "more information required") updates the evidence and reopens review.
      await tx.query(`UPDATE parcel_claims SET evidence_type=$2,evidence_reference_hash=$3,evidence_note=$4,courier=COALESCE($5,courier),status='pending',updated_at=now() WHERE id=$1`, [open.id, input.evidenceType, sha(`ref:${ref.toUpperCase()}`), note, input.courier?.slice(0, 60) ?? null]);
      await audit(tx, studentUserId, "claim.updated", open.id, { evidenceType: input.evidenceType });
      return { claimId: open.id, message: CLAIM_RECEIVED };
    }
    const parcel = (await tx.query<{ id: string }>(`SELECT p.id FROM parcels p JOIN collection_centres c ON c.id=p.collection_centre_id WHERE c.campus_id=$1 AND upper(regexp_replace(p.tracking_number,'[^A-Za-z0-9]','','g'))=$2 AND p.status NOT IN ('collected','returned') LIMIT 1`, [campusId, tracking])).rows[0];
    const claimId = id("claim");
    await tx.query(`INSERT INTO parcel_claims (id,student_user_id,campus_id,parcel_id,tracking_hash,tracking_last4,courier,evidence_type,evidence_reference_hash,evidence_note,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending')`,
      [claimId, studentUserId, campusId, parcel?.id ?? null, h, tracking.slice(-4), input.courier?.slice(0, 60) ?? null, input.evidenceType, sha(`ref:${ref.toUpperCase()}`), note]);
    await audit(tx, studentUserId, "claim.submitted", claimId, { evidenceType: input.evidenceType });
    return { claimId, message: CLAIM_RECEIVED };
  });
}

export async function listMyClaims(db: PostgresConnection, studentUserId: string) {
  return (await db.query(`SELECT id,tracking_last4 AS "trackingLast4",courier,status,decision_note AS "decisionNote",created_at AS "createdAt",updated_at AS "updatedAt" FROM parcel_claims WHERE student_user_id=$1 ORDER BY created_at DESC LIMIT 50`, [studentUserId])).rows;
}

/** Staff queue: open claims linked to parcels at the staff member's centre, with competing-claim counts. */
export async function listCentreClaims(db: PostgresConnection, context: TrustedScope) {
  return (await db.query(`SELECT c.id,c.status,c.evidence_type AS "evidenceType",c.evidence_note AS "evidenceNote",left(c.evidence_reference_hash,8) AS "evidenceFingerprint",c.courier,c.created_at AS "createdAt",
      p.id AS "parcelId",p.tracking_number AS "trackingNumber",p.label_name AS "labelName",p.status AS "parcelStatus",p.student_user_id AS "currentStudentId",
      u.id AS "studentId",COALESCE(u.display_name,u.email) AS "studentName",COALESCE(sp.student_number,'') AS "studentNumber",
      (SELECT count(*)::int FROM parcel_claims o WHERE o.parcel_id=c.parcel_id AND o.status IN ('pending','more_info')) AS "openClaimsForParcel"
    FROM parcel_claims c JOIN parcels p ON p.id=c.parcel_id JOIN users u ON u.id=c.student_user_id LEFT JOIN student_profiles sp ON sp.user_id=u.id
    WHERE p.collection_centre_id=$1 AND c.status IN ('pending','more_info') ORDER BY c.created_at`, [context.collectionCentreId])).rows;
}

/**
 * Unmatched parcels at the staff member's centre that were saved with a likely (unique exact-name)
 * candidate. Verification still happens through a claim (the candidate's own shipment record); a
 * candidate who is no longer the single eligible match is dropped from the list.
 */
export async function listLikelyMatches(db: PostgresConnection, context: TrustedScope) {
  if (context.role !== "staff" || !context.collectionCentreId) throw new Error("Authorized staff context is required.");
  const rows = (await db.query<{ parcelId: string; trackingNumber: string; labelName: string; parcelStatus: string; receivedAt: string; candidateId: string; candidateName: string | null; studentNumber: string; claimStatus: string | null }>(`SELECT p.id AS "parcelId",p.tracking_number AS "trackingNumber",p.label_name AS "labelName",p.status AS "parcelStatus",p.received_at AS "receivedAt",
      e.metadata->>'candidateUserId' AS "candidateId",u.display_name AS "candidateName",sp.student_number AS "studentNumber",
      (SELECT c.status FROM parcel_claims c WHERE c.parcel_id=p.id AND c.student_user_id=u.id ORDER BY c.created_at DESC LIMIT 1) AS "claimStatus"
    FROM parcels p
    JOIN LATERAL (SELECT metadata FROM parcel_events pe WHERE pe.parcel_id=p.id AND pe.event_type='parcel.recipient_suggested' ORDER BY pe.created_at DESC LIMIT 1) e ON true
    JOIN users u ON u.id=e.metadata->>'candidateUserId' JOIN student_profiles sp ON sp.user_id=u.id
    WHERE p.collection_centre_id=$1 AND p.student_user_id IS NULL AND p.status IN ('received','on_hold') ORDER BY p.received_at LIMIT 200`, [context.collectionCentreId])).rows;
  const out: typeof rows = [];
  for (const r of rows) { const m = await exactNameCandidates(db, context.campusId, r.labelName); if (m.length === 1 && m[0].id === r.candidateId) out.push(r); }
  return out;
}

async function isSupervisor(tx: PostgresTransactionContext, actorId: string, centreId: string) {
  return !!(await tx.query(`SELECT 1 FROM staff_profiles sp JOIN centre_memberships cm ON cm.user_id=sp.user_id AND cm.collection_centre_id=sp.collection_centre_id WHERE sp.user_id=$1 AND sp.role='supervisor' AND sp.collection_centre_id=$2 AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now())`, [actorId, centreId])).rows[0];
}

export type ClaimDecision = { decision: "approve"; recordVerified: boolean; reason?: string } | { decision: "reject" | "more_info"; note: string };

/**
 * Decides a claim. Lock order matches every other parcel change (parcel, then claims), so two staff
 * approving competing claims at once serialise: the second sees the parcel already assigned.
 */
export async function decideClaim(db: PostgresConnection, context: TrustedScope, claimId: string, d: ClaimDecision) {
  if (context.role !== "staff" || !context.collectionCentreId) throw new Error("Authorized staff context is required.");
  return db.transaction(async (tx) => {
    const ref = (await tx.query<{ parcel_id: string | null }>(`SELECT parcel_id FROM parcel_claims WHERE id=$1`, [claimId])).rows[0];
    if (!ref?.parcel_id) throw new Error("Claim not found, or its parcel hasn't arrived yet.");
    const parcel = await lockedParcel(tx, ref.parcel_id);
    if (parcel.collection_centre_id !== context.collectionCentreId) throw new Error("This claim is outside your collection centre.");
    const claim = (await tx.query<{ student_user_id: string; status: string; tracking_last4: string }>(`SELECT student_user_id,status,tracking_last4 FROM parcel_claims WHERE id=$1 FOR UPDATE`, [claimId])).rows[0];
    if (!claim || !["pending", "more_info"].includes(claim.status)) throw new Error("This claim has already been decided.");
    if (d.decision !== "approve") {
      const note = d.note?.trim();
      if (!note || note.length < 5) throw new Error(terms("Add a short note for the student (at least 5 characters)."));
      const status = d.decision === "reject" ? "rejected" : "more_info";
      await tx.query(`UPDATE parcel_claims SET status=$2,decided_by=$3,decided_at=now(),decision_note=$4,updated_at=now(),evidence_purge_after=CASE WHEN $2='rejected' THEN now()+($5 * interval '1 day') ELSE NULL END WHERE id=$1`, [claimId, status, context.actorId, note.slice(0, 300), EVIDENCE_RETENTION_DAYS]);
      await audit(tx, context.actorId, `claim.${status}`, claimId, { parcelId: parcel.id }, parcel.collection_centre_id);
      await queueClaimEmail(tx, claimId, claim.student_user_id, claim.tracking_last4, status, note.slice(0, 300));
      return { status };
    }
    const competing = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM parcel_claims WHERE parcel_id=$1 AND status IN ('pending','more_info') AND id<>$2`, [parcel.id, claimId])).rows[0].n;
    if (competing > 0 && !(await isSupervisor(tx, context.actorId, parcel.collection_centre_id))) throw new Error(terms("Other students have claimed this parcel too: a supervisor must decide."));
    // The normal assignment: eligibility, the claim as evidence, supervisor + reason if it already had a recipient.
    const result = await assignRecipientLocked(tx, context, parcel, claim.student_user_id, { reason: d.reason, evidence: { method: "verified_claim", claimId, recordVerified: d.recordVerified } });
    await tx.query(`UPDATE parcel_claims SET status='approved',decided_by=$2,decided_at=now(),updated_at=now(),evidence_purge_after=now()+($3 * interval '1 day') WHERE id=$1`, [claimId, context.actorId, EVIDENCE_RETENTION_DAYS]);
    const others = (await tx.query<{ id: string; student_user_id: string; tracking_last4: string }>(`UPDATE parcel_claims SET status='rejected',decided_by=$2,decided_at=now(),decision_note='Another claim for this parcel was verified.',updated_at=now(),evidence_purge_after=now()+($3 * interval '1 day') WHERE parcel_id=$1 AND id<>$4 AND status IN ('pending','more_info') RETURNING id,student_user_id,tracking_last4`, [parcel.id, context.actorId, EVIDENCE_RETENTION_DAYS, claimId])).rows;
    for (const o of others) await queueClaimEmail(tx, o.id, o.student_user_id, o.tracking_last4, "rejected", "Another claim for this parcel was verified.");
    await audit(tx, context.actorId, "claim.approved", claimId, { parcelId: parcel.id, competingClosed: others.length, recipientChanged: result.changed }, parcel.collection_centre_id);
    await queueClaimEmail(tx, claimId, claim.student_user_id, claim.tracking_last4, "approved", null);
    return { status: "approved", parcelStatus: result.status };
  });
}

/** Retention: evidence notes of decided claims are erased after the retention period (worker job). */
export async function purgeClaimEvidence(db: Pick<PostgresConnection, "query">) {
  // Evidence under an active legal hold (on the parcel, the student or the parcel's centre) is kept.
  const r = await db.query(`UPDATE parcel_claims pc SET evidence_note=NULL,evidence_reference_hash='purged' WHERE pc.evidence_purge_after < now() AND pc.evidence_reference_hash<>'purged'
    AND NOT ${UNDER_LEGAL_HOLD("pc.parcel_id", "pc.student_user_id", "(SELECT p.collection_centre_id FROM parcels p WHERE p.id=pc.parcel_id)")} RETURNING pc.id`);
  return r.rows.length;
}
