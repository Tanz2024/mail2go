import { terms } from "../../../frontend/src/lib/organization";
import { createHash, randomBytes } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { hashPickupToken, issuePickupCredentialInTransaction, type IssuedCredential } from "./credentials";
import { eventCycle, queueParcelNotification, suppressPendingParcelEmails } from "./notifications";
import { exactNameCandidates, linkClaimsToParcel, normalizeName, normalizeReference } from "./delivery";
import { guardHandoverAgainstReturn } from "./returns";


export interface TrustedScope {
  actorId: string;
  campusId: string;
  collectionCentreId?: string;
  role: "student" | "staff";
  verified: true;
}

export interface ParcelCommandContext extends TrustedScope { studentUserId?: string; }
export interface RegisteredParcel { id: string; trackingNumber: string; status: string; }
export interface PickupVerification { credentialId: string; parcelId: string; studentUserId: string; collectionCentreId: string; }
export interface ReadyParcelResult { parcelId: string; status: "ready"; credential: IssuedCredential; }

const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;

/**
 * How staff established who a parcel belongs to. A name on the label is never enough: names repeat
 * (one name can belong to a hundred students). Each method is checked here, at the API boundary:
 * - student_id_on_label / university_email_on_label: staff type or scan what is PRINTED on the label,
 *   and it must equal the selected student's directory record (and registry record, if linked);
 * - in_person_shipment_record: the student is at the counter, their ID card was checked AND they showed
 *   a shipment record from their own authenticated account (courier app, store order or courier email)
 *   listing this parcel's tracking number and matching recipient details. An ID card alone proves
 *   identity, not ownership; a tracking number alone proves nothing.
 * Without one of these the parcel is saved unmatched under Exceptions.
 * Only minimal metadata is kept (method, record type, a short hash of the record reference) — never the
 * label identifier, an email address or an ID-card image.
 */
export const RECIPIENT_EVIDENCE = ["student_id_on_label", "university_email_on_label", "delivery_reference_on_label", "in_person_shipment_record", "verified_claim"] as const;
export const SHIPMENT_RECORD_TYPES = ["courier_app", "online_store_order", "courier_email"] as const;
export type RecipientEvidence = (typeof RECIPIENT_EVIDENCE)[number];
export interface RecipientEvidenceInput { method?: string; labelIdentifier?: string; labelName?: string; shipmentRecordType?: string; shipmentReference?: string; idCardChecked?: boolean; recordShowsTrackingAndRecipient?: boolean; claimId?: string; recordVerified?: boolean }

const NO_EVIDENCE = terms("Verify the recipient: enter the student ID or university email printed on the label, or (in person) check their ID card and a shipment record for this tracking number. A name alone is not enough — save the parcel as unmatched instead.");
const normId = (v: string) => v.trim().toUpperCase().replace(/[\s-]+/g, "");

/** Checks the evidence against the directory for this student; returns the audit metadata to record. */
async function verifyEvidence(tx: PostgresTransactionContext, raw: RecipientEvidenceInput | undefined, studentUserId: string, parcelId?: string): Promise<Record<string, unknown>> {
  const e = raw ?? {};
  if (!e.method || !(RECIPIENT_EVIDENCE as readonly string[]).includes(e.method)) throw new Error(NO_EVIDENCE);
  // Name on the label, when staff entered it, must be this student's registered name (exact, normalised):
  // an ID, email or reference printed next to someone else's name is a conflict to investigate.
  if (e.labelName?.trim()) {
    const names = (await tx.query<{ name: string | null; preferred: string | null }>(`SELECT u.display_name AS name,sp.preferred_name AS preferred FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=$1`, [studentUserId])).rows[0];
    const label = normalizeName(e.labelName);
    if (!names || ![names.name, names.preferred].some((n) => n && normalizeName(n) === label)) throw new Error(terms("Identity conflict: the name on the label isn't the selected student's registered name. Save the parcel as unmatched for investigation."));
  }
  if (e.method === "delivery_reference_on_label") {
    const ref = normalizeReference(e.labelIdentifier ?? "");
    if (!ref) throw new Error(terms("Enter the Mail2Go reference exactly as printed on the label (M2G-XXXXXXXX)."));
    const row = (await tx.query<{ user_id: string; status: string }>(`SELECT user_id,status FROM delivery_references WHERE reference=$1`, [ref])).rows[0];
    if (!row || row.status !== "active") throw new Error(terms("That isn't an active Mail2Go reference. Check the label, or save the parcel as unmatched."));
    if (row.user_id !== studentUserId) throw new Error(terms("Identity conflict: that Mail2Go reference belongs to a different student. Save the parcel as unmatched for investigation."));
    return { recipientEvidence: e.method, labelIdentifierMatched: true, labelNameChecked: !!e.labelName?.trim() };
  }
  if (e.method === "verified_claim") {
    // Only reachable through claim approval (decideClaim), which locks the claim and parcel first.
    const claim = (await tx.query<{ evidence_type: string }>(`SELECT evidence_type FROM parcel_claims WHERE id=$1 AND student_user_id=$2 AND parcel_id IS NOT DISTINCT FROM $3 AND status IN ('pending','more_info')`, [e.claimId ?? "", studentUserId, parcelId ?? null])).rows[0];
    if (!claim || e.recordVerified !== true) throw new Error(terms("Approving a claim needs an open claim by this student for this parcel, and confirmation that the shipment record was verified."));
    return { recipientEvidence: e.method, claimId: e.claimId, shipmentRecordType: claim.evidence_type, recordVerified: true };
  }
  if (e.method === "student_id_on_label" || e.method === "university_email_on_label") {
    const label = (e.labelIdentifier ?? "").trim();
    if (label.length < 3 || label.length > 200) throw new Error(terms("Enter the student ID or university email exactly as printed on the label."));
    const rec = (await tx.query<{ student_number: string; email: string; registry_number: string | null; registry_email: string | null }>(`SELECT sp.student_number,u.email,ei.identity_number AS registry_number,ei.email::text AS registry_email FROM users u JOIN student_profiles sp ON sp.user_id=u.id LEFT JOIN eligible_identities ei ON ei.user_id=u.id AND ei.status='active' WHERE u.id=$1`, [studentUserId])).rows[0];
    const matches = !!rec && (e.method === "student_id_on_label"
      ? normId(label) === normId(rec.student_number) && (!rec.registry_number || normId(label) === normId(rec.registry_number))
      : label.toLowerCase() === rec.email.toLowerCase() && (!rec.registry_email || label.toLowerCase() === rec.registry_email.toLowerCase()));
    if (!matches) throw new Error(e.method === "student_id_on_label" ? terms("The student ID on the label doesn't match the selected student. Check the label, or save the parcel as unmatched.") : terms("The email on the label doesn't match the selected student's university email. Check the label, or save the parcel as unmatched."));
    return { recipientEvidence: e.method, labelIdentifierMatched: true };
  }
  const ref = (e.shipmentReference ?? "").trim();
  if (e.idCardChecked !== true || e.recordShowsTrackingAndRecipient !== true || !(SHIPMENT_RECORD_TYPES as readonly string[]).includes(e.shipmentRecordType ?? "") || ref.length < 4 || ref.length > 80) {
    throw new Error(terms("In-person matching needs the student's ID card checked AND a shipment record from their own account (courier app, store order or courier email) showing this tracking number and matching recipient details, with its reference."));
  }
  return { recipientEvidence: e.method, idCardChecked: true, shipmentRecordType: e.shipmentRecordType, shipmentReferenceHash: createHash("sha256").update(ref.toUpperCase()).digest("hex").slice(0, 16) };
}

/** Supervisors of the parcel's own centre may change an existing recipient; counter staff may not. */
async function requireSupervisor(tx: PostgresTransactionContext, actorId: string, centreId: string) {
  const ok = (await tx.query(`SELECT 1 FROM staff_profiles sp JOIN users u ON u.id=sp.user_id JOIN centre_memberships cm ON cm.user_id=sp.user_id AND cm.collection_centre_id=sp.collection_centre_id
      WHERE sp.user_id=$1 AND sp.role='supervisor' AND sp.collection_centre_id=$2 AND u.status='active' AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now())`, [actorId, centreId])).rows[0];
  if (!ok) throw new Error("Only a supervisor at this centre can change a parcel's recipient.");
}
const eventHash = () => createHash("sha256").update(randomBytes(32)).digest("hex");

function requireTrusted(context: TrustedScope) {
  if (!context.verified || !context.actorId || !context.campusId) throw new Error("Trusted authorization context is required.");
}
function staff(context: TrustedScope) { requireTrusted(context); if (context.role !== "staff" || !context.collectionCentreId) throw new Error("Authorized staff context is required."); }
function student(context: ParcelCommandContext) { requireTrusted(context); if (context.role !== "student" || !context.studentUserId) throw new Error(terms("Authorized student context is required.")); }

async function recordEvent(tx: PostgresTransactionContext, context: TrustedScope, parcelId: string, action: string, metadata: Record<string, unknown> = {}) {
  await tx.query(`INSERT INTO parcel_events (id, parcel_id, event_type, actor_id, metadata) VALUES ($1,$2,$3,$4,$5::jsonb)`, [id("event"), parcelId, action, context.actorId, JSON.stringify(metadata)]);
  await tx.query(`INSERT INTO audit_events (id, actor_id, campus_id, collection_centre_id, action, entity_type, entity_id, metadata, event_hash) VALUES ($1,$2,$3,$4,$5,'parcel',$6,$7::jsonb,$8)`, [id("audit"), context.actorId, context.campusId, context.collectionCentreId ?? null, action, parcelId, JSON.stringify(metadata), eventHash()]);
}

export async function lockedParcel(tx: PostgresTransactionContext, parcelId: string) {
  const result = await tx.query<{ id: string; tracking_number: string; status: string; student_user_id: string | null; campus_id: string; collection_centre_id: string; storage_location_id: string | null }>(`SELECT p.id,p.tracking_number,p.status,p.student_user_id,p.collection_centre_id,p.storage_location_id,c.campus_id FROM parcels p JOIN collection_centres c ON c.id=p.collection_centre_id WHERE p.id=$1 FOR UPDATE`, [parcelId]);
  if (!result.rows[0]) throw new Error("Parcel not found.");
  return result.rows[0];
}
function assertParcelScope(parcel: { campus_id: string; collection_centre_id: string }, context: TrustedScope) {
  if (parcel.campus_id !== context.campusId || (context.collectionCentreId && parcel.collection_centre_id !== context.collectionCentreId)) throw new Error("Parcel is outside the authorized scope.");
}

export async function registerParcel(db: PostgresConnection, context: TrustedScope, input: { id?: string; trackingNumber: string; courier: string; sizeClass: string; collectionCentreId: string; labelName: string; receivedAt: Date }): Promise<RegisteredParcel> {
  staff(context);
  if (input.collectionCentreId !== context.collectionCentreId) throw new Error("Parcel centre is outside the authorized scope.");
  const parcelId = input.id ?? id("parcel");
  return db.transaction(async (tx) => {
    const centre = await tx.query<{ campus_id: string }>(`SELECT campus_id FROM collection_centres WHERE id=$1`, [input.collectionCentreId]);
    if (centre.rows[0]?.campus_id !== context.campusId) throw new Error(terms("Parcel centre is outside the authorized campus."));
    const existing = await tx.query<RegisteredParcel>(`SELECT id,tracking_number AS "trackingNumber",status FROM parcels WHERE collection_centre_id=$1 AND tracking_number=$2 FOR UPDATE`, [input.collectionCentreId, input.trackingNumber]);
    if (existing.rows[0]) { if (input.id && existing.rows[0].id === input.id) return existing.rows[0]; throw new Error("Duplicate tracking number."); }
    const result = await tx.query<RegisteredParcel>(`INSERT INTO parcels (id,tracking_number,courier,size_class,collection_centre_id,label_name,status,received_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,'received',$7,$7) RETURNING id,tracking_number AS "trackingNumber",status`, [parcelId, input.trackingNumber, input.courier, input.sizeClass, input.collectionCentreId, input.labelName, input.receivedAt]);
    await recordEvent(tx, context, parcelId, "parcel.registered", { trackingNumber: input.trackingNumber });
    await linkClaimsToParcel(tx, parcelId, input.trackingNumber, input.collectionCentreId);
    return result.rows[0];
  });
}

/** Intake plus optional recipient/storage assignment in one transaction. */
export async function registerParcelWithAssignments(db: PostgresConnection, context: TrustedScope, input: { id?: string; trackingNumber: string; courier: string; sizeClass: string; collectionCentreId: string; labelName: string; receivedAt: Date; studentUserId?: string; storageLocationId?: string; recipientEvidence?: RecipientEvidenceInput; suggestedCandidateId?: string }): Promise<RegisteredParcel & { suggestionRecorded?: boolean }> {
  staff(context);
  if (input.studentUserId && !input.recipientEvidence?.method) throw new Error(NO_EVIDENCE);
  if (input.studentUserId && input.suggestedCandidateId) throw new Error("A likely candidate can only be recorded on an unmatched parcel.");
  if (input.collectionCentreId !== context.collectionCentreId) throw new Error("Parcel centre is outside the authorized scope.");
  const parcelId = input.id ?? id("parcel");
  return db.transaction(async (tx) => {
    let evidence: Record<string, unknown> | null = null;
    const centre = await tx.query<{ campus_id: string }>(`SELECT campus_id FROM collection_centres WHERE id=$1`, [input.collectionCentreId]);
    if (centre.rows[0]?.campus_id !== context.campusId) throw new Error(terms("Parcel centre is outside the authorized campus."));
    const existing = await tx.query<RegisteredParcel>(`SELECT id,tracking_number AS "trackingNumber",status FROM parcels WHERE collection_centre_id=$1 AND tracking_number=$2 FOR UPDATE`, [input.collectionCentreId, input.trackingNumber]);
    if (existing.rows[0]) throw new Error("Duplicate tracking number.");
    if (input.studentUserId) {
      const student = await tx.query(`SELECT 1 FROM users u JOIN student_profiles sp ON sp.user_id=u.id JOIN campus_memberships cm ON cm.user_id=sp.user_id LEFT JOIN legacy_auth_accounts la ON la.subject_id=u.id
        WHERE sp.user_id=$1 AND cm.campus_id=$2 AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now()) AND u.status='active' AND COALESCE(la.disabled,false)=false
          AND NOT EXISTS (SELECT 1 FROM eligible_identities ei WHERE ei.user_id=u.id AND ei.status<>'active')`, [input.studentUserId, context.campusId]);
      if (!student.rows[0]) throw new Error(terms("Student is not an active, eligible student at this campus."));
      evidence = await verifyEvidence(tx, input.recipientEvidence, input.studentUserId);
    }
    if (input.storageLocationId) {
      const location = await tx.query<{ collection_centre_id: string; capacity: number; active: boolean }>(`SELECT collection_centre_id,capacity,active FROM storage_locations WHERE id=$1 FOR UPDATE`, [input.storageLocationId]);
      if (!location.rows[0] || location.rows[0].collection_centre_id !== input.collectionCentreId) throw new Error("Storage location is unavailable or outside the parcel centre.");
      const used = await tx.query<{ n: string }>(`SELECT count(*) AS n FROM parcels WHERE storage_location_id=$1 AND status NOT IN ('collected','returned')`, [input.storageLocationId]);
      if (!location.rows[0].active || Number(used.rows[0].n) >= location.rows[0].capacity) throw new Error("Storage location is unavailable: full or not taking new parcels.");
    }
    const result = await tx.query<RegisteredParcel>(`INSERT INTO parcels (id,tracking_number,courier,size_class,student_user_id,collection_centre_id,label_name,status,received_at,updated_at,storage_location_id) VALUES ($1,$2,$3,$4,$5,$6,$7,'received',$8,$8,$9) RETURNING id,tracking_number AS "trackingNumber",status`, [parcelId, input.trackingNumber, input.courier, input.sizeClass, input.studentUserId ?? null, input.collectionCentreId, input.labelName, input.receivedAt, input.storageLocationId ?? null]);
    await recordEvent(tx, context, parcelId, "parcel.registered", { trackingNumber: input.trackingNumber, studentUserId: input.studentUserId ?? null, ...(evidence ?? { recipientEvidence: null }), locationId: input.storageLocationId ?? null });
    if (input.studentUserId) await queueParcelNotification(tx, parcelId, "received", input.studentUserId);
    // A likely (name-only) match is kept as a parcel event for the verification queue — never an assignment,
    // notification or QR. Recorded only if the candidate is still the single eligible exact-name student.
    let suggestionRecorded = false;
    if (input.suggestedCandidateId) {
      const candidates = await exactNameCandidates(tx, context.campusId, input.labelName);
      if (candidates.length === 1 && candidates[0].id === input.suggestedCandidateId) {
        await recordEvent(tx, context, parcelId, "parcel.recipient_suggested", { candidateUserId: input.suggestedCandidateId, signal: "unique_exact_name", verified: false });
        suggestionRecorded = true;
      }
    }
    await linkClaimsToParcel(tx, parcelId, input.trackingNumber, input.collectionCentreId);
    return { ...result.rows[0], suggestionRecorded };
  });
}

export interface RecipientResult { id: string; status: string; changed: boolean; previousStatus?: string; credentialsRevoked?: number; emailsSuppressed?: number }

/**
 * Matches a parcel to a student, or corrects the recipient. Everything happens in one transaction with
 * the parcel row locked (lock order: parcel, then credentials — the same as handover):
 * - staff only, inside the parcel's centre; collected/returned parcels can never change hands;
 * - the new student must be an active account with a current campus membership at the parcel's campus
 *   and, if registry-linked, an active eligibility record;
 * - assigning the same student again is a no-op;
 * - every assignment records how ownership was verified (RECIPIENT_EVIDENCE) — never a name alone;
 * - a CORRECTION (the parcel already had a recipient) is supervisor-only and needs a written reason; every outstanding pickup
 *   QR is revoked, the former student's unsent emails are cancelled and their in-app notices for this
 *   parcel stop being shown to them (rows are kept for audit);
 * - a Ready parcel goes back to Processing: staff must physically re-check it and confirm readiness
 *   again, which is the only way a new QR (and the Ready email) reaches the new student.
 */
export async function assignRecipient(db: PostgresConnection, context: TrustedScope, parcelId: string, studentUserId: string, correction: { reason?: string; evidence?: RecipientEvidenceInput } = {}): Promise<RecipientResult> {
  staff(context);
  if (!studentUserId) throw new Error(terms("A student is required."));
  if (!correction.evidence?.method) throw new Error(NO_EVIDENCE);
  return db.transaction(async (tx) => {
    const parcel = await lockedParcel(tx, parcelId);
    return assignRecipientLocked(tx, context, parcel, studentUserId, correction);
  });
}

/** The assignment itself, on a parcel row the caller has already locked (used by claim approval too). */
export async function assignRecipientLocked(tx: PostgresTransactionContext, context: TrustedScope, parcel: Awaited<ReturnType<typeof lockedParcel>>, studentUserId: string, correction: { reason?: string; evidence?: RecipientEvidenceInput } = {}): Promise<RecipientResult> {
  staff(context);
  if (!correction.evidence?.method) throw new Error(NO_EVIDENCE);
  const parcelId = parcel.id;
  assertParcelScope(parcel, context);
  if (parcel.status === "collected" || parcel.status === "returned") throw new Error("Collected or returned parcels can't be reassigned.");
  if (parcel.student_user_id === studentUserId) return { id: parcel.id, status: parcel.status, changed: false };
  const eligible = await tx.query(`SELECT 1 FROM users u JOIN student_profiles sp ON sp.user_id=u.id
      JOIN campus_memberships cm ON cm.user_id=u.id AND cm.campus_id=$2 AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now())
      LEFT JOIN legacy_auth_accounts la ON la.subject_id=u.id
    WHERE u.id=$1 AND u.status='active' AND COALESCE(la.disabled,false)=false
      AND NOT EXISTS (SELECT 1 FROM eligible_identities ei WHERE ei.user_id=u.id AND ei.status<>'active')`, [studentUserId, parcel.campus_id]);
  if (!eligible.rows[0]) throw new Error(terms("Student is not an active, eligible student at this parcel's campus."));
  const evidence = await verifyEvidence(tx, correction.evidence, studentUserId, parcelId);
  const previous = parcel.student_user_id;
  if (!previous) {
    await tx.query(`UPDATE parcels SET student_user_id=$2,updated_at=now() WHERE id=$1`, [parcelId, studentUserId]);
      await tx.query(`UPDATE parcel_claims SET status='rejected',decided_by=$2,decided_at=now(),decision_note='Parcel ownership was verified through another intake method.',updated_at=now() WHERE parcel_id=$1 AND status='invited'`, [parcelId, context.actorId]);
      await tx.query(`UPDATE email_outbox SET status='cancelled',body='[suppressed]',html_body=NULL,next_attempt_at=NULL,last_error='parcel assigned before confirmation',last_error_code='confirmation_obsolete' WHERE idempotency_key LIKE 'claim-confirmation:%' AND status IN ('pending','failed','leased') AND id IN (SELECT e.id FROM email_outbox e JOIN parcel_claims c ON c.id=substring(e.idempotency_key from 20) WHERE c.parcel_id=$1)`, [parcelId]);
    await recordEvent(tx, context, parcelId, "parcel.recipient_changed", { studentUserId, previousStudentId: null, previousStatus: parcel.status, ...evidence });
    if (["received", "processing"].includes(parcel.status)) await queueParcelNotification(tx, parcelId, "received", studentUserId);
    return { id: parcel.id, status: parcel.status, changed: true };
  }
  await requireSupervisor(tx, context.actorId, parcel.collection_centre_id);
  const reason = correction.reason?.trim() ?? "";
  if (reason.length < 10) throw new Error("A correction reason of at least 10 characters is required to change the recipient.");
  const nextStatus = parcel.status === "ready" ? "processing" : parcel.status;
  const revoked = await tx.query(`UPDATE pickup_credentials SET revoked_at=now() WHERE parcel_id=$1 AND revoked_at IS NULL AND redeemed_at IS NULL RETURNING id`, [parcelId]);
  // Unsent mail to the former student, including a row a worker has leased but not finished (the
  // worker re-checks ownership before handing anything to the provider). Sent mail can't be recalled.
  const suppressed = await tx.query(`UPDATE email_outbox e SET status='cancelled',body='[suppressed]',html_body=NULL,next_attempt_at=NULL,lease_token=NULL,lease_expires_at=NULL,last_error='recipient corrected',last_error_code='recipient_corrected'
      FROM notifications n WHERE e.notification_id=n.id AND n.parcel_id=$1 AND n.student_user_id=$2 AND e.status IN ('pending','failed','leased') RETURNING e.id`, [parcelId, previous]);
  const alreadySent = await tx.query<{ n: string }>(`SELECT count(*) AS n FROM email_outbox e JOIN notifications n ON n.id=e.notification_id WHERE n.parcel_id=$1 AND n.student_user_id=$2 AND e.status='sent'`, [parcelId, previous]);
  await tx.query(`UPDATE parcels SET student_user_id=$2,status=$3,ready_at=CASE WHEN $3='processing' AND status='ready' THEN NULL ELSE ready_at END,updated_at=now() WHERE id=$1`, [parcelId, studentUserId, nextStatus]);
  await recordEvent(tx, context, parcelId, "parcel.recipient_corrected", {
    previousStudentId: previous, studentUserId, reason, ...evidence, previousStatus: parcel.status, status: nextStatus,
    credentialsRevoked: revoked.rows.length, emailsSuppressed: suppressed.rows.length, emailsAlreadySent: Number(alreadySent.rows[0].n),
    reverificationRequired: parcel.status === "ready",
  });
  if (["received", "processing"].includes(nextStatus)) await queueParcelNotification(tx, parcelId, "received", `recipient:${studentUserId}`);
  return { id: parcel.id, status: nextStatus, changed: true, previousStatus: parcel.status, credentialsRevoked: revoked.rows.length, emailsSuppressed: suppressed.rows.length };
}

export async function transitionParcel(db: PostgresConnection, context: TrustedScope, parcelId: string, next: "processing" | "ready") { staff(context); return mutateParcel(db, context, parcelId, async (tx, parcel) => { const allowed = (parcel.status === "received" && next === "processing") || (parcel.status === "processing" && next === "ready"); if (!allowed) throw new Error("Invalid parcel status transition."); if (next === "processing" && !parcel.student_user_id) throw new Error(terms("Match this parcel to a student before processing it (invalid transition).")); await tx.query(`UPDATE parcels SET status=$2, processing_at=CASE WHEN $2='processing' THEN now() ELSE processing_at END, ready_at=CASE WHEN $2='ready' THEN now() ELSE ready_at END, updated_at=now() WHERE id=$1`, [parcelId, next]); await recordEvent(tx, context, parcelId, `parcel.${next}`, {}); return { id: parcel.id, status: next }; }); }

export async function markReadyAndIssueCredential(db: PostgresConnection, context: TrustedScope, parcelId: string, expiresAt: Date): Promise<ReadyParcelResult> {
  staff(context);
  return db.transaction(async (tx) => {
    const parcel = await lockedParcel(tx, parcelId);
    assertParcelScope(parcel, context);
    if (parcel.status !== "processing" || !parcel.student_user_id || !parcel.storage_location_id) throw new Error("Parcel is not eligible to become ready.");
    const location = await tx.query<{ collection_centre_id: string }>(`SELECT collection_centre_id FROM storage_locations WHERE id=$1 FOR UPDATE`, [parcel.storage_location_id]);
    if (!location.rows[0] || location.rows[0].collection_centre_id !== parcel.collection_centre_id) throw new Error("Parcel storage is inconsistent.");
    await tx.query(`UPDATE parcels SET status='ready',ready_at=now(),updated_at=now() WHERE id=$1 AND status='processing'`, [parcelId]);
    const credential = await issuePickupCredentialInTransaction(tx, { actorId: context.actorId, studentUserId: parcel.student_user_id, verified: true, parcelId, expiresAt });
    await suppressPendingParcelEmails(tx, parcelId, ["received", "hold", "released", "reminder", "ready"], "parcel state advanced to ready");
    // The compatibility staging API has a single Ready operation and its isolated
    // transaction adapter does not expose parcel_events; the Nest path below uses
    // eventCycle for repeated Ready cycles after a hold.
    await queueParcelNotification(tx, parcelId, "ready", "0");
    await recordEvent(tx, context, parcelId, "parcel.ready", { credentialId: credential.credentialId });
    return { parcelId, status: "ready", credential };
  });
}

export async function markReadyWithConfirmations(db: PostgresConnection, context: TrustedScope, parcelId: string, confirmations: { studentConfirmed: boolean; locationConfirmed: boolean; physicallyPresent: boolean }, expiresAt: Date): Promise<ReadyParcelResult> {
  staff(context);
  if (!confirmations.studentConfirmed || !confirmations.locationConfirmed || !confirmations.physicallyPresent) throw new Error(terms("Confirm the student assignment, storage location and physical placement before marking ready."));
  return db.transaction(async (tx) => {
    const parcel = await lockedParcel(tx, parcelId);
    assertParcelScope(parcel, context);
    if (parcel.status !== "processing" || !parcel.student_user_id || !parcel.storage_location_id) throw new Error("Parcel is not eligible to become ready.");
    const student = await tx.query<{ email: string; display_name: string }>(`SELECT email,display_name FROM users WHERE id=$1 AND status='active'`, [parcel.student_user_id]);
    const location = await tx.query<{ collection_centre_id: string }>(`SELECT collection_centre_id FROM storage_locations WHERE id=$1 FOR UPDATE`, [parcel.storage_location_id]);
    if (!student.rows[0] || !location.rows[0] || location.rows[0].collection_centre_id !== parcel.collection_centre_id) throw new Error("Parcel readiness data is inconsistent.");
    await tx.query(`UPDATE parcels SET status='ready',ready_at=now(),updated_at=now() WHERE id=$1 AND status='processing'`, [parcelId]);
    const credential = await issuePickupCredentialInTransaction(tx, { actorId: context.actorId, studentUserId: parcel.student_user_id, verified: true, parcelId, expiresAt });
    await suppressPendingParcelEmails(tx, parcelId, ["received", "hold", "released", "reminder", "ready"], "parcel state advanced to ready");
    // Each Ready cycle (e.g. again after a hold) is its own notification.
    await queueParcelNotification(tx, parcelId, "ready", await eventCycle(tx, parcelId, "parcel.ready"));
    await recordEvent(tx, context, parcelId, "parcel.ready", { credentialId: credential.credentialId });
    return { parcelId, status: "ready", credential };
  });
}

export async function placeParcelOnHold(db: PostgresConnection, context: TrustedScope, parcelId: string, reason: string, note?: string) { staff(context); return mutateParcel(db, context, parcelId, async (tx, parcel) => { if (parcel.status === "collected") throw new Error("Collected parcels cannot be placed on hold."); await tx.query(`UPDATE parcels SET status='on_hold',hold_reason=$2,hold_note=$3,updated_at=now() WHERE id=$1`, [parcelId, reason, note ?? null]); await tx.query(`UPDATE pickup_credentials SET revoked_at=now() WHERE parcel_id=$1 AND revoked_at IS NULL AND redeemed_at IS NULL`, [parcelId]); await suppressPendingParcelEmails(tx, parcelId, ["received", "ready", "released", "reminder"], "parcel placed on hold"); await recordEvent(tx, context, parcelId, "parcel.hold", { reason }); return { id: parcel.id, status: "on_hold" }; }); }

export async function releaseParcelHold(db: PostgresConnection, context: TrustedScope, parcelId: string) { staff(context); return mutateParcel(db, context, parcelId, async (tx, parcel) => { if (parcel.status !== "on_hold") throw new Error("Parcel is not on hold."); await tx.query(`UPDATE parcels SET status='processing',hold_reason=NULL,hold_note=NULL,updated_at=now() WHERE id=$1`, [parcelId]); await tx.query(`UPDATE parcel_holds SET released_by=$2,released_at=now() WHERE parcel_id=$1 AND released_at IS NULL`, [parcelId, context.actorId]); await suppressPendingParcelEmails(tx, parcelId, ["received", "ready", "hold", "reminder"], "parcel hold released"); await recordEvent(tx, context, parcelId, "parcel.hold_released", {}); return { id: parcel.id, status: "processing" }; }); }

export async function assignStorage(db: PostgresConnection, context: TrustedScope, parcelId: string, locationId: string) { staff(context); return mutateParcel(db, context, parcelId, async (tx, parcel) => { /* Lock the location row first: concurrent assignments to it serialise here (the 0007 trigger re-checks in the same transaction). */ const location = await tx.query<{ collection_centre_id: string; capacity: number; active: boolean }>(`SELECT collection_centre_id,capacity,active FROM storage_locations WHERE id=$1 FOR UPDATE`, [locationId]); if (!location.rows[0] || location.rows[0].collection_centre_id !== parcel.collection_centre_id) throw new Error("Storage location is unavailable or outside the parcel centre."); if (parcel.storage_location_id !== locationId) { const used = await tx.query<{ n: string }>(`SELECT count(*) AS n FROM parcels WHERE storage_location_id=$1 AND id<>$2 AND status NOT IN ('collected','returned')`, [locationId, parcelId]); if (!location.rows[0].active || Number(used.rows[0].n) >= location.rows[0].capacity) throw new Error("Storage location is unavailable: full or not taking new parcels."); } await tx.query(`UPDATE parcels SET storage_location_id=$2,updated_at=now() WHERE id=$1`, [parcelId, locationId]); await recordEvent(tx, context, parcelId, "parcel.storage_assigned", { locationId }); return { id: parcel.id, status: parcel.status }; }); }

export async function placeOnHold(db: PostgresConnection, context: TrustedScope, parcelId: string, reason: string, note?: string) {
  staff(context);
  if (!["missing_on_shelf", "wrong_recipient", "damaged", "unmatched_recipient", "other"].includes(reason)) throw new Error("Invalid hold reason.");
  if ((reason === "missing_on_shelf" || reason === "damaged") && (!note || note.trim().length < 10)) throw new Error("An evidence note of at least 10 characters is required.");
  return db.transaction(async (tx) => {
    const parcel = await lockedParcel(tx, parcelId); assertParcelScope(parcel, context);
    if (!["received", "processing", "ready"].includes(parcel.status)) throw new Error("Only active parcels can be placed on hold.");
    await tx.query(`UPDATE parcels SET status='on_hold',hold_reason=$2,hold_note=$3,updated_at=now() WHERE id=$1`, [parcelId, reason, note?.trim() || null]);
    await tx.query(`UPDATE pickup_credentials SET revoked_at=now() WHERE parcel_id=$1 AND redeemed_at IS NULL AND revoked_at IS NULL`, [parcelId]);
    await suppressPendingParcelEmails(tx, parcelId, ["received", "ready", "released", "reminder"], "parcel placed on hold");
    await queueParcelNotification(tx, parcelId, "hold", await eventCycle(tx, parcelId, "parcel.hold"));
    await recordEvent(tx, context, parcelId, "parcel.hold", { reason, note: note?.trim() || null });
    return { id: parcelId, status: "on_hold" };
  });
}

export async function releaseHold(db: PostgresConnection, context: TrustedScope, parcelId: string) {
  staff(context);
  return db.transaction(async (tx) => {
    const parcel = await lockedParcel(tx, parcelId); assertParcelScope(parcel, context);
    if (parcel.status !== "on_hold") throw new Error("Parcel is not on hold.");
    if (!parcel.student_user_id || !parcel.storage_location_id) throw new Error("Match the parcel and assign storage before releasing the hold.");
    await tx.query(`UPDATE parcels SET status='processing',hold_reason=NULL,hold_note=NULL,updated_at=now() WHERE id=$1`, [parcelId]);
    await suppressPendingParcelEmails(tx, parcelId, ["received", "ready", "hold", "reminder"], "parcel hold released");
    await queueParcelNotification(tx, parcelId, "released", await eventCycle(tx, parcelId, "parcel.hold_released"));
    await recordEvent(tx, context, parcelId, "parcel.hold_released", {});
    return { id: parcelId, status: "processing" };
  });
}

export async function recordShelfSearch(db: PostgresConnection, context: TrustedScope, parcelId: string, found: boolean, searchedLocationId?: string, note?: string) {
  staff(context);
  if (!note?.trim()) throw new Error("A search note is required.");
  return db.transaction(async (tx) => {
    const parcel = await lockedParcel(tx, parcelId); assertParcelScope(parcel, context);
    if (parcel.status !== "on_hold") throw new Error("Shelf searches require a parcel on hold.");
    const metadata = { found, searchedLocationId: searchedLocationId ?? null, note: note.trim() };
    await recordEvent(tx, context, parcelId, "parcel.shelf_search", metadata);
    return { attempt: { parcelId, found, searchedLocationId: searchedLocationId ?? null, note: note.trim() } };
  });
}

/** Queue one idempotent reminder for an eligible, still-uncollected parcel. */
export async function sendParcelReminder(db: PostgresConnection, context: TrustedScope, parcelId: string) {
  staff(context);
  return db.transaction(async (tx) => {
    const parcel = await lockedParcel(tx, parcelId); assertParcelScope(parcel, context);
    if (parcel.status !== "ready" || !parcel.student_user_id) throw new Error("Only ready, uncollected parcels can be reminded.");
    const eligible = await tx.query(`SELECT 1 FROM users u JOIN parcels p ON p.student_user_id=u.id JOIN collection_centres c ON c.id=p.collection_centre_id WHERE p.id=$1 AND u.status='active' AND c.active`, [parcelId]);
    if (!eligible.rows[0]) throw new Error("Parcel reminder recipient is not eligible.");
    // At most one manual reminder per parcel per day.
    const cycle = `manual:${new Date().toISOString().slice(0, 10)}`;
    const key = `parcel:reminder:${parcelId}:${cycle}`;
    const notificationId = await queueParcelNotification(tx, parcelId, "reminder", cycle);
    if (!notificationId) return { parcelId, queued: false, idempotencyKey: key };
    await recordEvent(tx, context, parcelId, "notification.reminder", { notificationId, idempotencyKey: key });
    return { parcelId, queued: true, idempotencyKey: key };
  });
}

async function mutateParcel<T>(db: PostgresConnection, context: TrustedScope, parcelId: string, work: (tx: PostgresTransactionContext, parcel: Awaited<ReturnType<typeof lockedParcel>>) => Promise<T>) { return db.transaction(async (tx) => { const parcel = await lockedParcel(tx, parcelId); assertParcelScope(parcel, context); return work(tx, parcel); }); }

/** Validates a presented pickup code. Read-only: the handover re-checks everything under row locks. */
export async function verifyPickup(db: PostgresConnection, context: TrustedScope, token: string, now = new Date()): Promise<PickupVerification> {
  staff(context);
  const row = (await db.query<PickupVerification & { expires_at: Date | string; redeemed_at: Date | null; revoked_at: Date | null; status: string; campus_id: string; collection_centre_id: string; owner: string | null }>(`SELECT pc.id AS "credentialId",pc.parcel_id AS "parcelId",pc.student_user_id AS "studentUserId",p.collection_centre_id AS "collectionCentreId",p.collection_centre_id,pc.expires_at,pc.redeemed_at,pc.revoked_at,p.status,p.student_user_id AS owner,c.campus_id FROM pickup_credentials pc JOIN parcels p ON p.id=pc.parcel_id JOIN collection_centres c ON c.id=p.collection_centre_id WHERE pc.token_hash=$1`, [hashPickupToken(token)])).rows[0];
  // A code issued to a former recipient never verifies, even if somehow left unrevoked.
  if (!row || row.revoked_at || row.redeemed_at || row.status !== "ready" || new Date(row.expires_at) <= now || row.owner !== row.studentUserId) throw new Error("Pickup credential is invalid.");
  assertParcelScope(row, context);
  return { credentialId: row.credentialId, parcelId: row.parcelId, studentUserId: row.studentUserId, collectionCentreId: row.collectionCentreId };
}

export async function confirmHandover(db: PostgresConnection, context: TrustedScope, input: { token: string; identityConfirmed: boolean; identityMethod: string; proxyName?: string; proxyAuthorizationRef?: string }, now = new Date()) {
  staff(context);
  if (!input.identityConfirmed) throw new Error("Identity confirmation is required.");
  const found = await verifyPickup(db, context, input.token, now);
  return db.transaction(async (tx) => {
    // Same lock order as a recipient correction (parcel, then credential), then every check again:
    // a correction that committed after the read above makes this handover fail, never succeed.
    const parcel = await lockedParcel(tx, found.parcelId);
    assertParcelScope(parcel, context);
    await guardHandoverAgainstReturn(tx, parcel.id, context.actorId, parcel.collection_centre_id);
    const credential = (await tx.query<{ student_user_id: string; expires_at: Date | string; revoked_at: Date | null; redeemed_at: Date | null }>(`SELECT student_user_id,expires_at,revoked_at,redeemed_at FROM pickup_credentials WHERE id=$1 AND token_hash=$2 FOR UPDATE`, [found.credentialId, hashPickupToken(input.token)])).rows[0];
    if (!credential || credential.revoked_at || credential.redeemed_at || new Date(credential.expires_at) <= now || parcel.status !== "ready" || credential.student_user_id !== parcel.student_user_id) throw new Error("Pickup credential is no longer valid for this parcel.");
    const verified = { ...found, studentUserId: parcel.student_user_id!, collectionCentreId: parcel.collection_centre_id };
    const location = await tx.query<{ label: string | null; rack: string; level: number; slot: number }>(`SELECT label,rack,level,slot FROM storage_locations WHERE id=$1`, [parcel.storage_location_id]);
    const storageLocationLabel = location.rows[0]?.label ?? (location.rows[0] ? `${location.rows[0].rack} · ${location.rows[0].level} · ${location.rows[0].slot}` : "—");
    const redeemed = await tx.query(`UPDATE pickup_credentials SET redeemed_at=$2 WHERE id=$1 AND redeemed_at IS NULL AND revoked_at IS NULL RETURNING id`, [verified.credentialId, now]);
    if (!redeemed.rows.length) throw new Error("Credential was already redeemed.");
    const updated = await tx.query(`UPDATE parcels SET status='collected',collected_at=$2,storage_location_id=NULL,updated_at=$2 WHERE id=$1 AND status='ready' RETURNING id`, [verified.parcelId, now]);
    if (!updated.rows.length) throw new Error("Parcel is no longer eligible for collection.");
    await tx.query(`INSERT INTO handover_records (id,parcel_id,credential_id,student_user_id,staff_user_id,collection_centre_id,identity_method,proxy_name,proxy_authorization_ref,collected_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id("handover"), verified.parcelId, verified.credentialId, verified.studentUserId, context.actorId, verified.collectionCentreId, input.identityMethod, input.proxyName ?? null, input.proxyAuthorizationRef ?? null, now]);
    await recordEvent(tx, context, verified.parcelId, "pickup.collected", { identityMethod: input.identityMethod });
    await suppressPendingParcelEmails(tx, verified.parcelId, ["received", "ready", "hold", "released", "reminder"], "parcel collected");
    await queueParcelNotification(tx, verified.parcelId, "collected", "0");
    return { parcelId: verified.parcelId, credentialId: verified.credentialId, status: "collected" as const, storageLocationLabel };
  });
}
