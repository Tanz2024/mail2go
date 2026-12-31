import { readAndValidateSqlite, type LegacyAuthRecord } from "./validate-sqlite";
import type { DemoData } from "../../../frontend/src/lib/types";
import { createHash } from "node:crypto";

const q = (v: unknown) => v === null || v === undefined ? "NULL" : `'${String(v).replaceAll("'", "''")}'`;
const incoming = (column: string) => {
  if (column === "metadata" || column === "closed_dates") return `incoming.${column}::jsonb`;
  if (column === "found" || column === "accepts_oversized" || column === "accepts_perishable" || column === "disabled") return `incoming.${column}::boolean`;
  if (column === "version" || column === "level" || column === "slot" || column === "attempts") return `incoming.${column}::integer`;
  if (column.endsWith("_at") || column === "expires_at" || column === "valid_until") return `incoming.${column}::timestamptz`;
  return `incoming.${column}`;
};
const strictInsert = (table: string, columns: string[], rows: unknown[][], keys: string[][]) => {
  if (!rows.length) return "";
  const duplicateChecks = keys.map((key) => {
    const positions = key.map((column) => columns.indexOf(column));
    const seen = new Set<string>();
    for (const row of rows) {
      const value = JSON.stringify(positions.map((position) => row[position]));
      if (positions.every((position) => row[position] === null || row[position] === undefined)) continue;
      if (seen.has(value)) throw new Error(`Duplicate incoming ${table} key: ${key.join(",")}`);
      seen.add(value);
    }
  });
  void duplicateChecks;
  const values = rows.map((r) => `(${r.map(q).join(",")})`).join(",\n");
  const preflight = keys.map((key) => {
    const equality = columns.map((column) => `t.${column} IS NOT DISTINCT FROM ${incoming(column)}`).join(" AND ");
    // PostgreSQL unique constraints permit multiple NULLs; equality here must
    // mirror that behavior rather than treating NULL as an existing key.
    const match = key.map((column) => `t.${column} = ${incoming(column)}`).join(" AND ");
    return `DO $$ BEGIN IF EXISTS (SELECT 1 FROM ${table} t JOIN (VALUES\n${values}\n) AS incoming(${columns.join(",")}) ON ${match} WHERE NOT (${equality})) THEN RAISE EXCEPTION 'conflicting imported ${table} record'; END IF; END $$;`;
  }).join("\n");
  const conflict = keys[0].join(",");
  return `${preflight}\nINSERT INTO ${table} (${columns.join(",")}) VALUES\n${values}\nON CONFLICT (${conflict}) DO NOTHING;\n`;
};

/** Produces reviewable SQL only; it never opens or writes to PostgreSQL. */
export function exportPostgresSql(data: DemoData, auth: LegacyAuthRecord = { accounts: [], sessions: [], outbox: [] }): string {
  const out: string[] = ["BEGIN;", "SET CONSTRAINTS ALL DEFERRED;"];
  out.push(strictInsert("universities", ["id", "code", "name", "email_domain"], [[data.university.id, data.university.shortName, data.university.name, data.university.emailDomain]], [["id"], ["code"]]));
  out.push(strictInsert("campuses", ["id", "university_id", "code", "name"], data.campuses.map((c) => [c.id, c.universityId, c.id, c.name]), [["id"], ["university_id", "code"]]));
  out.push(strictInsert("collection_centres", ["id", "campus_id", "code", "name", "address", "hours", "closed_dates", "accepts_oversized", "accepts_perishable"], data.centres.map((c) => [c.id, c.campusId, c.shortName, c.name, c.address, c.hours, c.closedDates ? JSON.stringify(c.closedDates) : null, c.acceptsOversized ?? false, c.acceptsPerishable ?? false]), [["id"], ["campus_id", "code"]]));
  out.push(strictInsert("storage_locations", ["id", "collection_centre_id", "rack", "level", "slot", "size_class"], data.locations.map((l) => [l.id, l.collectionCentreId, l.rack, l.level, l.slot, l.size]), [["id"], ["collection_centre_id", "rack", "level", "slot"]]));
  out.push(strictInsert("users", ["id", "email", "display_name", "status"], [
    ...data.students.map((s) => [s.id, s.email, s.name, "active"]),
    ...data.staff.map((s) => [s.id, `${s.id.replace(/^staff-/, "")}@campus.example`, s.name, "active"]),
  ], [["id"], ["email"]]));
  out.push(strictInsert("staff_profiles", ["user_id", "role", "collection_centre_id"], data.staff.map((s) => [s.id, s.role, s.collectionCentreId]), [["user_id"]]));
  out.push(strictInsert("student_profiles", ["user_id", "student_number", "current_status", "preferred_name", "campus_id", "phone", "residence"], data.students.map((s) => [s.id, s.studentNumber, "synthetic", s.preferredName, s.campusId, s.phone, s.residence]), [["user_id"], ["student_number"]]));
  out.push(strictInsert("parcels", ["id", "tracking_number", "courier", "size_class", "student_user_id", "collection_centre_id", "status", "label_name", "notes", "hold_reason", "hold_note", "storage_location_id", "received_at", "processing_at", "ready_at", "collected_at", "updated_at"], data.parcels.map((p) => [p.id, p.trackingNumber, p.courier, p.size, p.studentId, p.collectionCentreId, p.status, p.labelName, p.notes, p.holdReason, p.holdNote, p.storageLocationId, p.receivedAt, p.processingAt, p.readyAt, p.collectedAt, p.updatedAt ?? p.receivedAt]), [["id"], ["collection_centre_id", "tracking_number"], ["storage_location_id"]]));
  out.push(strictInsert("pickup_credentials", ["id", "parcel_id", "student_user_id", "token_hash", "token_ciphertext", "issued_at", "expires_at", "redeemed_at", "revoked_at"], data.credentials.map((c) => [c.id, c.parcelId, c.studentId, createHash("sha256").update(`legacy:${c.code}`).digest("hex"), null, c.issuedAt, c.expiresAt, c.redeemedAt, c.revokedAt]), [["id"], ["token_hash"]]));
  out.push(strictInsert("notifications", ["id", "student_user_id", "parcel_id", "kind", "title", "message", "email_to", "email_subject", "email_body", "read_at", "created_at"], data.notifications.map((n) => [n.id, n.studentId, n.parcelId, n.kind, n.title, n.message, n.email?.to, n.email?.subject, n.email?.body, n.read ? n.createdAt : null, n.createdAt]), [["id"]]));
  const notificationIds = new Set(data.notifications.map((notification) => notification.id));
  out.push(strictInsert("email_outbox", ["id", "notification_id", "recipient", "subject", "body", "status", "attempts", "next_attempt_at", "last_error", "sent_at", "created_at", "legacy_notification_id"], auth.outbox.map((o) => [o.id, notificationIds.has(o.notificationId) ? o.notificationId : null, o.recipient, o.subject, o.body, o.status, o.attempts, o.nextAttemptAt, o.lastError, o.sentAt, o.createdAt, o.notificationId]), [["id"]]));
  out.push(strictInsert("proxy_requests", ["id", "parcel_id", "student_user_id", "proxy_name", "identity_details", "authorization_code_hash", "expires_at", "status", "reviewed_by", "reviewed_at", "used_at", "collection_id", "created_at", "rejection_reason", "cancelled_at"], data.proxyRequests.map((p) => [p.id, p.parcelId, p.studentId, p.proxyName, p.identityDetails, p.authorizationCode ? createHash("sha256").update(`legacy:${p.authorizationCode}`).digest("hex") : null, p.expiresAt, p.status, p.reviewedBy, p.reviewedAt, p.usedAt, p.collectionId, p.createdAt, p.rejectionReason, p.cancelledAt]), [["id"]]));
  out.push(strictInsert("handover_records", ["id", "parcel_id", "credential_id", "student_user_id", "staff_user_id", "collection_centre_id", "identity_method", "proxy_name", "proxy_authorization_ref", "collected_at", "storage_location_label"], data.collections.map((c) => [c.id, c.parcelId, c.credentialId, c.studentId, c.staffId, data.parcels.find((p) => p.id === c.parcelId)?.collectionCentreId, c.identityMethod, c.proxyName, c.proxyAuthorizationRef, c.collectedAt, c.storageLocationLabel]), [["id"]]));
  const userIds = new Set([...data.students.map((s) => s.id), ...data.staff.map((s) => s.id)]);
  out.push(strictInsert("audit_events", ["id", "actor_id", "action", "entity_type", "entity_id", "metadata", "event_hash", "created_at", "legacy_actor_id"], data.audit.map((a) => [a.id, userIds.has(a.actorId) ? a.actorId : null, a.action, "parcel", a.parcelId, JSON.stringify({ detail: a.detail }), `legacy:${a.id}`, a.at, a.actorId]), [["id"], ["event_hash"]]));
  out.push(strictInsert("shelf_search_attempts", ["id", "parcel_id", "staff_user_id", "started_at", "found", "searched_location_id", "note"], data.shelfSearches.map((x) => [x.id, x.parcelId, x.staffId, x.startedAt, x.found, x.searchedLocationId, x.note]), [["id"]]));
  out.push(strictInsert("legacy_auth_accounts", ["id", "email", "password_hash", "role", "subject_id", "disabled"], auth.accounts.map((a) => [a.id, a.email, a.passwordHash, a.role, a.subjectId, !!a.disabled]), [["id"], ["email"]]));
  out.push(strictInsert("legacy_auth_sessions", ["token_hash", "account_id", "created_at", "expires_at"], auth.sessions.map((s) => [s.tokenHash, s.accountId, s.createdAt, s.expiresAt]), [["token_hash"]]));
  out.push(strictInsert("legacy_snapshot_metadata", ["id", "version"], [["singleton", data.version]], [["id"]]));
  out.push("COMMIT;");
  return out.join("\n");
}

if (process.argv[1]?.endsWith("export-postgres-sql.js")) {
  const input = process.argv[2];
  if (!input) throw new Error("Usage: export-postgres-sql.js <sqlite-path> [sql-output]");
  const { data, auth, report } = readAndValidateSqlite(input);
  if (!report.valid) throw new Error(`Reconciliation failed: ${report.errors.join("; ")}`);
  const sql = exportPostgresSql(data, auth);
  const output = process.argv[3];
  if (output) require("node:fs").writeFileSync(output, sql, { flag: "wx" });
  else process.stdout.write(sql);
}
