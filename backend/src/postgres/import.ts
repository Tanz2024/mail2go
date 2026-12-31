import { terms, tt } from "../../../frontend/src/lib/organization";
import { createHash, randomBytes } from "node:crypto";
import type { ImportReport, ImportRow } from "../../../frontend/src/lib/domain/import";
import { importNotes, planImport } from "../../../frontend/src/lib/domain/import";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import type { TrustedScope } from "./parcel-workflows";
import { queueParcelNotification } from "./notifications";
import { linkClaimsToParcel } from "./delivery";

const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
function report(rows: ImportRow[]): ImportReport { const summary = { total: rows.length, imported: 0, exception: 0, duplicate: 0, invalid: 0 }; for (const row of rows) summary[row.outcome]++; return { rows, summary }; }
export async function previewImport(db: PostgresConnection, scope: TrustedScope, csv: string): Promise<ImportReport> {
  if (scope.role !== "staff" || !scope.collectionCentreId) throw new Error("Authorized staff context is required.");
  const students = await db.query<{ id: string; studentNumber: string; displayName: string; preferredName: string | null; email: string }>(`SELECT u.id,sp.student_number AS "studentNumber",COALESCE(u.display_name,'') AS "displayName",sp.preferred_name AS "preferredName",u.email FROM student_profiles sp JOIN users u ON u.id=sp.user_id JOIN campus_memberships cm ON cm.user_id=u.id WHERE cm.campus_id=(SELECT campus_id FROM collection_centres WHERE id=$1) AND u.status='active'`, [scope.collectionCentreId]);
  const existing = await db.query<{ trackingNumber: string }>(`SELECT tracking_number AS "trackingNumber" FROM parcels WHERE collection_centre_id=$1`, [scope.collectionCentreId]);
  // The same planner as the SQLite runtime and the demo, so a file is judged identically everywhere.
  const plan = planImport({ parcels: existing.rows, students: students.rows.map((s) => ({ id: s.id, studentNumber: s.studentNumber, name: s.displayName, preferredName: s.preferredName ?? s.displayName, email: s.email })) }, csv);
  if (!plan.ok) throw new Error(plan.error.message);
  return plan.value;
}

export async function commitImport(db: PostgresConnection, scope: TrustedScope, input: { csv: string; report: ImportReport }) {
  if (scope.role !== "staff" || !scope.collectionCentreId) throw new Error("Authorized staff context is required.");
  return db.transaction(async (tx) => {
    const persisted: ImportRow[] = [];
    for (let row of input.report.rows) {
      if (row.outcome !== "imported" && row.outcome !== "exception") { persisted.push(row); continue; }
      // Never trust a report's match: the label's student ID must still belong to that active student at
      // this campus. Anything else is saved unmatched (Exceptions), so no email or QR goes to a guess.
      if (row.outcome === "imported") {
        const ok = row.studentId && row.studentNumber ? (await tx.query(`SELECT 1 FROM student_profiles sp JOIN users u ON u.id=sp.user_id JOIN campus_memberships cm ON cm.user_id=u.id AND cm.campus_id=$3 AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now())
            WHERE sp.user_id=$1 AND sp.student_number=$2 AND u.status='active' AND NOT EXISTS (SELECT 1 FROM eligible_identities ei WHERE ei.user_id=u.id AND ei.status<>'active')`, [row.studentId, row.studentNumber.replace(/\s+/g, ""), scope.campusId])).rows[0] : null;
        if (!ok) row = { ...row, outcome: "exception", studentId: null, reason: terms("Recipient not verified by student ID — match it under Exceptions") };
      }
      const parcelId = id("parcel"); const result = await tx.query<{ id: string }>(`INSERT INTO parcels (id,tracking_number,courier,size_class,student_user_id,collection_centre_id,label_name,status,received_at,updated_at,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,'received',now(),now(),$8) ON CONFLICT (collection_centre_id,tracking_number) DO NOTHING RETURNING id`, [parcelId, row.trackingNumber, row.courier, row.size, row.studentId, scope.collectionCentreId, row.labelName || row.studentName || tt`Student ID ${row.studentNumber}`, importNotes(row) ?? null]);
      if (!result.rows[0]) { persisted.push({ ...row, outcome: "duplicate", reason: "Already registered." }); continue; }
      // Only a student-ID match is ever "imported" (matchStudent never matches on a name alone).
      await tx.query(`INSERT INTO parcel_events (id,parcel_id,event_type,actor_id,metadata) VALUES ($1,$2,'parcel.registered',$3,$4::jsonb)`, [id("event"), parcelId, scope.actorId, JSON.stringify({ source: "csv", outcome: row.outcome, studentUserId: row.studentId ?? null, recipientEvidence: row.outcome === "imported" && row.studentId ? "student_id_on_label" : null, labelIdentifierMatched: row.outcome === "imported" && !!row.studentId })]);
      if (row.outcome === "imported" && row.studentId) await queueParcelNotification(tx, parcelId, "received", row.studentId);
      await linkClaimsToParcel(tx, parcelId, row.trackingNumber, scope.collectionCentreId!);
      persisted.push({ ...row, parcelId });
    }
    const auditId = id("audit");
    await tx.query(`INSERT INTO audit_events (id,actor_id,campus_id,collection_centre_id,action,entity_type,metadata,event_hash) VALUES ($1,$2,$3,$4,'parcel.bulk_imported','parcel',$5::jsonb,$6)`, [auditId, scope.actorId, scope.campusId, scope.collectionCentreId, JSON.stringify(report(persisted).summary), createHash("sha256").update(auditId).digest("hex")]);
    return { report: report(persisted) };
  });
}
