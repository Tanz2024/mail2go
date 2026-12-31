import { terms } from "../../../frontend/src/lib/organization";
import { createHash, randomInt } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";

/**
 * Mail2Go delivery references ("M2G-Q7F4K2N9"): a permanent, random, address-routing identifier per
 * student that they may add to shopping-site addresses. It is NOT a login, an ownership token or a
 * pickup credential — it only tells staff which account the sender addressed, and is checked at intake
 * like a printed student ID (active, belongs to the selected student, name on the label consistent).
 * 8 characters from a 31-letter alphabet without look-alikes (0/O, 1/I/L): ~8.5 × 10^11 values, not
 * derived from the student number, email or any internal id, and never reused (see migration 0013).
 */

export const REFERENCE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const REFERENCE = /^M2G-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;

export function generateReference() {
  let s = "";
  for (let i = 0; i < 8; i++) s += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  return `M2G-${s}`;
}

/** Accepts what staff type or scan ("m2g q7f4k2n9", "M2GQ7F4K2N9"); null when it can't be a reference. */
export function normalizeReference(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!s.startsWith("M2G") || s.length !== 11) return null;
  const ref = `M2G-${s.slice(3)}`;
  return REFERENCE.test(ref) ? ref : null;
}

/**
 * Exact-name comparison for consistency checks only (never as ownership evidence): case, accents,
 * punctuation spacing and repeated whitespace are ignored; nothing fuzzier than that.
 */
export const normalizeName = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[.,']/g, " ").replace(/\s+/g, " ").trim();

type Q = Pick<PostgresTransactionContext, "query">;

/** The student's active reference, created on first use (idempotent and race-safe). */
export async function ensureDeliveryReference(db: Q, userId: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await db.query<{ reference: string }>(`SELECT reference FROM delivery_references WHERE user_id=$1 AND status='active'`, [userId])).rows[0];
    if (existing) return existing.reference;
    // A collision with any reference ever issued (primary key) or a concurrent first visit (one-active index)
    // inserts nothing; the loop then re-reads or tries a fresh value.
    await db.query(`INSERT INTO delivery_references (reference,user_id,status) VALUES ($1,$2,'active') ON CONFLICT DO NOTHING`, [generateReference(), userId]);
  }
  throw new Error("Could not create a delivery reference. Please try again.");
}

/** Retires the current reference and issues a new one (old one stays reserved, never reused). */
export async function rotateDeliveryReference(db: PostgresConnection, userId: string): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 11))`, [`delivery-ref:${userId}`]);
    await tx.query(`UPDATE delivery_references SET status='retired',retired_at=now() WHERE user_id=$1 AND status='active'`, [userId]);
    const ref = await ensureDeliveryReference(tx, userId);
    await tx.query(`INSERT INTO audit_events (id,actor_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,$2,'delivery_reference.rotated','student',$2,'{}'::jsonb,md5(random()::text))`, [`audit_${Date.now().toString(36)}${randomInt(1e9).toString(36)}`, userId]);
    return ref;
  });
}

/** What the student dashboard shows: their own reference and the real collection-centre address(es). */
export async function studentDeliveryDetails(db: PostgresConnection, userId: string) {
  const student = (await db.query<{ name: string | null; campus_id: string | null; campus: string | null }>(`SELECT u.display_name AS name,cm.campus_id,cp.name AS campus FROM users u JOIN student_profiles sp ON sp.user_id=u.id
      LEFT JOIN campus_memberships cm ON cm.user_id=u.id AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now()) LEFT JOIN campuses cp ON cp.id=cm.campus_id
      WHERE u.id=$1 AND u.status='active'`, [userId])).rows[0];
  if (!student) throw new Error(terms("Student account not found."));
  const reference = await ensureDeliveryReference(db, userId);
  const centres = student.campus_id ? (await db.query<{ id: string; name: string; address: string; hours: string }>(`SELECT id,name,address,hours FROM collection_centres WHERE campus_id=$1 AND active ORDER BY name`, [student.campus_id])).rows : [];
  return { reference, name: student.name ?? "", campus: student.campus, centres };
}

export interface ResolveResult {
  /** Directory students at this campus whose registered name matches the label exactly (capped). A hint, never evidence. */
  nameMatches: number;
  /** The single exact-name candidate, shown as "possible recipient" — not verified. */
  candidate?: { id: string; name: string; studentNumber: string };
  reference?: { status: "matched" | "not_a_reference" | "unknown" | "retired" | "ineligible" | "name_conflict"; student?: { id: string; name: string; studentNumber: string } };
  /** The intake verdict, by priority: reference, then student ID, then university email, then name. */
  match: RecipientMatch;
}

export type MatchStatus = "verified" | "likely" | "ambiguous" | "conflict" | "unknown" | "none";
export interface RecipientMatch {
  status: MatchStatus;
  via?: "reference" | "student_id" | "email" | "name";
  /** Machine reason, translated by the client. */
  reason: "reference_matched" | "student_id_matched" | "email_matched" | "unique_name" | "multiple_names" | "no_name_match"
    | "identifier_unknown" | "identifier_ineligible" | "reference_retired" | "not_a_reference" | "name_conflict" | "identifiers_disagree" | "no_details";
  student?: { id: string; name: string; studentNumber: string };
  /** For "verified" only: the evidence the register call should send (the server checks it again). */
  evidence?: { method: "delivery_reference_on_label" | "student_id_on_label" | "university_email_on_label"; labelIdentifier: string };
}

/** Active account, current membership at the campus, login not disabled, registry record (if linked) active. */
const ELIGIBLE = `u.status='active' AND EXISTS (SELECT 1 FROM campus_memberships cm WHERE cm.user_id=u.id AND cm.campus_id=$CAMPUS AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now()))
  AND NOT EXISTS (SELECT 1 FROM legacy_auth_accounts la WHERE la.subject_id=u.id AND la.disabled) AND NOT EXISTS (SELECT 1 FROM eligible_identities ei WHERE ei.user_id=u.id AND ei.status<>'active')`;
const eligibleAt = (param: number) => ELIGIBLE.replaceAll("$CAMPUS", `$${param}`);

/** Eligible students at the campus whose registered name equals the label (exact after normalizeName). Capped at 101. */
export async function exactNameCandidates(db: Q, campusId: string, labelName: string) {
  const label = normalizeName(labelName);
  if (label.length < 2) return [];
  return (await db.query<{ id: string; name: string; student_number: string }>(`SELECT u.id,u.display_name AS name,sp.student_number FROM users u JOIN student_profiles sp ON sp.user_id=u.id
      WHERE ${eligibleAt(1)} AND lower(regexp_replace(regexp_replace(normalize(coalesce(u.display_name,''),NFKC),'[.,'']',' ','g'),'\\s+',' ','g')) = $2 LIMIT 101`, [campusId, label])).rows;
}

const normId = (v: string) => v.trim().toUpperCase().replace(/[\s-]+/g, "");
type Found = { status: "found"; student: { id: string; name: string; studentNumber: string }; names: (string | null)[] } | { status: "unknown" | "ineligible" | "retired" | "not_a_reference" };

/**
 * Looks up one printed identifier. Mirrors verifyEvidence in parcel-workflows (directory AND registry must
 * agree). A student who exists only at another campus looks "unknown", so the lookup can't probe other campuses.
 */
async function lookupIdentifier(db: Q, campusId: string, kind: "reference" | "student_id" | "email", raw: string): Promise<Found> {
  type Row = { user_id: string; name: string | null; preferred: string | null; student_number: string; eligible: boolean; here: boolean; ref_status?: string };
  const cols = `u.id AS user_id,u.display_name AS name,sp.preferred_name AS preferred,sp.student_number,(${eligibleAt(2)}) AS eligible,
    EXISTS (SELECT 1 FROM campus_memberships cm WHERE cm.user_id=u.id AND cm.campus_id=$2) AS here`;
  let rows: Row[];
  if (kind === "reference") {
    const ref = normalizeReference(raw);
    if (!ref) return { status: "not_a_reference" };
    rows = (await db.query<Row>(`SELECT ${cols},dr.status AS ref_status FROM delivery_references dr JOIN users u ON u.id=dr.user_id JOIN student_profiles sp ON sp.user_id=u.id WHERE dr.reference=$1`, [ref, campusId])).rows;
  } else if (kind === "student_id") {
    const v = normId(raw);
    if (v.length < 3) return { status: "unknown" };
    rows = (await db.query<Row>(`SELECT ${cols} FROM users u JOIN student_profiles sp ON sp.user_id=u.id
        WHERE upper(regexp_replace(sp.student_number,'[\\s-]+','','g'))=$1
          AND NOT EXISTS (SELECT 1 FROM eligible_identities ei WHERE ei.user_id=u.id AND ei.status='active' AND upper(regexp_replace(ei.identity_number,'[\\s-]+','','g'))<>$1)`, [v, campusId])).rows;
  } else {
    const v = raw.trim().toLowerCase();
    if (!v.includes("@")) return { status: "unknown" };
    rows = (await db.query<Row>(`SELECT ${cols} FROM users u JOIN student_profiles sp ON sp.user_id=u.id
        WHERE lower(u.email)=$1 AND NOT EXISTS (SELECT 1 FROM eligible_identities ei WHERE ei.user_id=u.id AND ei.status='active' AND ei.email IS NOT NULL AND lower(ei.email::text)<>$1)`, [v, campusId])).rows;
  }
  const local = rows.filter((r) => r.here);
  // Not here (or an identifier shared by two records, which the directory should never allow): treat as unknown.
  if (local.length !== 1) return { status: "unknown" };
  const r = local[0];
  if (r.ref_status && r.ref_status !== "active") return { status: "retired" };
  if (!r.eligible) return { status: "ineligible" };
  return { status: "found", student: { id: r.user_id, name: r.name ?? "", studentNumber: r.student_number }, names: [r.name, r.preferred] };
}

/**
 * Staff intake lookup inside the staff member's campus. Applies the matching priority to what is printed
 * on the label — Mail2Go reference, then student ID, then university email, then the name alone:
 * - an identifier that resolves to one eligible student, with no other identifier or label name
 *   disagreeing, is "verified" (and is checked again by verifyEvidence when the parcel is registered);
 * - a printed identifier that is unknown, retired, ineligible or contradicts the name/other identifiers
 *   is a "conflict" or "unknown" — never silently ignored in favour of the name;
 * - with no identifier, a single exact-name student is "likely" (a hint, never evidence), several are
 *   "ambiguous" and none is "unknown".
 * Nothing here assigns anything.
 */
export async function resolveRecipient(db: Q, campusId: string, input: { labelName?: string; reference?: string; studentId?: string; email?: string }): Promise<ResolveResult> {
  const label = normalizeName(input.labelName ?? "");
  const rows = await exactNameCandidates(db, campusId, input.labelName ?? "");
  const out: ResolveResult = { nameMatches: rows.length, match: { status: "none", reason: "no_details" } };
  if (rows.length === 1) out.candidate = { id: rows[0].id, name: rows[0].name, studentNumber: rows[0].student_number };
  const nameOk = (names: (string | null)[]) => label.length < 2 || names.some((n) => n && normalizeName(n) === label);

  const printed = ([["reference", input.reference], ["student_id", input.studentId], ["email", input.email]] as const)
    .filter((p): p is readonly ["reference" | "student_id" | "email", string] => !!p[1]?.trim());
  const found: { kind: "reference" | "student_id" | "email"; raw: string; result: Found }[] = [];
  for (const [kind, raw] of printed) found.push({ kind, raw: raw.trim(), result: await lookupIdentifier(db, campusId, kind, raw) });

  // Back-compatible reference block (the register page and earlier tests read it).
  const ref = found.find((f) => f.kind === "reference");
  if (ref) out.reference = ref.result.status === "found"
    ? { status: nameOk(ref.result.names) ? "matched" : "name_conflict", student: ref.result.student }
    : { status: ref.result.status };

  if (found.length) {
    const top = found[0];
    const failed = found.find((f) => f.result.status !== "found");
    if (failed) {
      const s = failed.result.status;
      out.match = { status: s === "unknown" ? "unknown" : "conflict", via: failed.kind, reason: s === "retired" ? "reference_retired" : s === "ineligible" ? "identifier_ineligible" : s === "not_a_reference" ? "not_a_reference" : "identifier_unknown" };
      return out;
    }
    const students = found.map((f) => (f.result as Extract<Found, { status: "found" }>));
    if (new Set(students.map((s) => s.student.id)).size > 1) { out.match = { status: "conflict", via: top.kind, reason: "identifiers_disagree" }; return out; }
    const s = students[0];
    if (!nameOk(s.names)) { out.match = { status: "conflict", via: top.kind, reason: "name_conflict", student: s.student }; return out; }
    const method = top.kind === "reference" ? "delivery_reference_on_label" : top.kind === "student_id" ? "student_id_on_label" : "university_email_on_label";
    out.match = { status: "verified", via: top.kind, reason: `${top.kind}_matched` as RecipientMatch["reason"], student: s.student, evidence: { method, labelIdentifier: top.raw } };
    return out;
  }
  if (label.length < 2) return out;
  out.match = rows.length === 1 ? { status: "likely", via: "name", reason: "unique_name", student: out.candidate }
    : rows.length > 1 ? { status: "ambiguous", via: "name", reason: "multiple_names" }
    : { status: "unknown", via: "name", reason: "no_name_match" };
  return out;
}

export const normalizeTracking = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Claims store tracking numbers only as this hash. */
export const trackingHash = (t: string) => createHash("sha256").update(`tracking:${normalizeTracking(t)}`).digest("hex");

/** Links open ownership claims to a parcel when it is registered (a claim may arrive before the parcel). */
export async function linkClaimsToParcel(tx: Q, parcelId: string, trackingNumber: string, collectionCentreId: string) {
  await tx.query(`UPDATE parcel_claims SET parcel_id=$1,updated_at=now() WHERE parcel_id IS NULL AND status IN ('pending','more_info') AND tracking_hash=$2 AND campus_id=(SELECT campus_id FROM collection_centres WHERE id=$3)`, [parcelId, trackingHash(trackingNumber), collectionCentreId]);
}
