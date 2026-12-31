import type { AuditEvent, Campus, CollectionCentre, DemoData, Notification, Parcel, PickupCredential, StorageLocation, Student, Staff } from "../../../frontend/src/lib/types";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { createFidelityReaders } from "./fidelity-readers";

export interface Scope { campusId?: string; collectionCentreId?: string; /** Parcels, credentials, notifications and students only: rows owned by this student. */ studentUserId?: string; }
export interface ReadRepositories {
  university(): Promise<import("../../../frontend/src/lib/types").University>;
  campuses(scope?: Scope): Promise<Campus[]>;
  centres(scope?: Scope): Promise<CollectionCentre[]>;
  locations(scope?: Scope): Promise<StorageLocation[]>;
  students(scope?: Scope): Promise<Student[]>;
  staff(scope?: Scope): Promise<Staff[]>;
  parcels(scope?: Scope): Promise<Parcel[]>;
  credentials(scope?: Scope): Promise<PickupCredential[]>;
  notifications(scope?: Scope): Promise<Notification[]>;
  audit(scope?: Scope): Promise<AuditEvent[]>;
  hydrate(scope?: Scope, strict?: boolean): Promise<DemoData>;
  /** One student's view: their own records plus their campus's centres. Never loads other students' rows. */
  studentSnapshot(studentUserId: string, campusId: string): Promise<DemoData>;
}

const scoped = (scope: Scope | undefined, alias = "c") => scope?.studentUserId ? { sql: " AND p.student_user_id = $1", values: [scope.studentUserId] } : scope?.collectionCentreId ? { sql: ` AND ${alias}.id = $1`, values: [scope.collectionCentreId] } : scope?.campusId ? { sql: ` AND ${alias}.campus_id = $1`, values: [scope.campusId] } : { sql: "", values: [] };
const iso = (v: Date | string | null | undefined) => v == null ? undefined : new Date(v).toISOString();

export function createReadRepositories(db: PostgresConnection): ReadRepositories {
  const fidelity = createFidelityReaders(db);
  return {
    async university() { return fidelity.university(); },
    async campuses(scope) { const s = scope?.campusId ? { sql: " WHERE c.id = $1", values: [scope.campusId] } : { sql: "", values: [] }; const r = await db.query<Campus>(`SELECT c.id,c.university_id AS "universityId",c.name FROM campuses c${s.sql}`, s.values); return r.rows; },
    async centres(scope) { const s = scoped(scope); const r = await db.query<CollectionCentre>(`SELECT c.id,c.campus_id AS "campusId",c.name,c.code AS "shortName",c.address,c.hours,c.closed_dates AS "closedDates",c.accepts_oversized AS "acceptsOversized",c.accepts_perishable AS "acceptsPerishable" FROM collection_centres c WHERE TRUE${s.sql}`, s.values); return r.rows; },
    async locations(scope) { const s = scope?.studentUserId ? { sql: " AND l.id IN (SELECT storage_location_id FROM parcels WHERE student_user_id = $1 AND storage_location_id IS NOT NULL)", values: [scope.studentUserId] } : scoped(scope, "c"); const r = await db.query<StorageLocation>(`SELECT l.id,l.collection_centre_id AS "collectionCentreId",l.rack,l.level,l.slot,l.size_class AS size,l.active,l.storage_kind AS kind,l.capacity,l.label,CASE WHEN l.storage_kind='individual_slot' THEN (SELECT p.id FROM parcels p WHERE p.storage_location_id=l.id AND p.status NOT IN ('collected','returned') LIMIT 1) END AS "parcelId" FROM storage_locations l JOIN collection_centres c ON c.id=l.collection_centre_id WHERE TRUE${s.sql}`, s.values); return r.rows; },
    async students(scope) { if (scope?.studentUserId) { const r = await db.query<Student>(`SELECT u.id,sp.student_number AS "studentNumber",u.display_name AS name,COALESCE(sp.preferred_name,u.display_name) AS "preferredName",u.email,sp.phone,sp.residence,sp.campus_id AS "campusId" FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=$1`, [scope.studentUserId]); return r.rows; } const campusClause = scope?.campusId ? " AND sp.campus_id = $1" : scope?.collectionCentreId ? " AND EXISTS (SELECT 1 FROM parcels spc WHERE spc.student_user_id=u.id AND spc.collection_centre_id=$1)" : ""; const values = scope?.campusId || scope?.collectionCentreId ? [scope.campusId ?? scope.collectionCentreId] : []; const r = await db.query<Student>(`SELECT u.id,sp.student_number AS "studentNumber",u.display_name AS name,COALESCE(sp.preferred_name,u.display_name) AS "preferredName",u.email,sp.phone,sp.residence,sp.campus_id AS "campusId" FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.status='active'${campusClause}`, values); return r.rows; },
    async staff(scope) { const s = scoped(scope, "c"); const r = await db.query<Staff>(`SELECT u.id,u.display_name AS name,sp.role,sp.collection_centre_id AS "collectionCentreId",c.campus_id AS "campusId" FROM users u JOIN staff_profiles sp ON sp.user_id=u.id JOIN collection_centres c ON c.id=sp.collection_centre_id WHERE u.status='active'${s.sql}`, s.values); return r.rows; },
    async parcels(scope) { const s = scoped(scope); const r = await db.query<Parcel>(`SELECT p.id,p.tracking_number AS "trackingNumber",p.courier,p.size_class AS size,p.student_user_id AS "studentId",p.label_name AS "labelName",p.collection_centre_id AS "collectionCentreId",p.status,p.notes,p.hold_reason AS "holdReason",p.hold_note AS "holdNote",p.storage_location_id AS "storageLocationId",p.received_at AS "receivedAt",p.processing_at AS "processingAt",p.ready_at AS "readyAt",p.collected_at AS "collectedAt",p.updated_at AS "updatedAt" FROM parcels p JOIN collection_centres c ON c.id=p.collection_centre_id WHERE true${s.sql}`, s.values); return r.rows.map((p) => ({ ...p, receivedAt: iso(p.receivedAt)!, processingAt: iso(p.processingAt), readyAt: iso(p.readyAt), collectedAt: iso(p.collectedAt), updatedAt: iso(p.updatedAt)! })); },
    async credentials(scope) { const s = scoped(scope); const r = await db.query<PickupCredential & { tokenCiphertext: string | null }>(`SELECT pc.id,pc.parcel_id AS "parcelId",pc.student_user_id AS "studentId",pc.token_hash AS "tokenHash",pc.token_ciphertext AS "tokenCiphertext",pc.issued_at AS "issuedAt",pc.expires_at AS "expiresAt",pc.redeemed_at AS "redeemedAt",pc.revoked_at AS "revokedAt" FROM pickup_credentials pc JOIN parcels p ON p.id=pc.parcel_id JOIN collection_centres c ON c.id=p.collection_centre_id WHERE true${s.sql}`, s.values); return r.rows.map((x) => ({ ...x, issuedAt: iso(x.issuedAt)!, expiresAt: iso(x.expiresAt), redeemedAt: iso(x.redeemedAt), revokedAt: iso(x.revokedAt) })); },
    async notifications(scope) { const s = scoped(scope); const r = await db.query<Notification & { readAt: Date | null, emailTo?: string, emailSubject?: string, emailBody?: string }>(`SELECT n.id,n.student_user_id AS "studentId",n.parcel_id AS "parcelId",n.kind,n.title,n.message,n.email_to AS "emailTo",n.email_subject AS "emailSubject",n.email_body AS "emailBody",n.read_at AS "readAt",n.created_at AS "createdAt" FROM notifications n JOIN parcels p ON p.id=n.parcel_id JOIN collection_centres c ON c.id=p.collection_centre_id WHERE true${s.sql}${scope?.studentUserId ? " AND n.student_user_id = $1" : ""}`, s.values); return r.rows.map((n) => ({ ...n, read: !!n.readAt, createdAt: iso(n.createdAt)!, email: n.emailTo && n.emailSubject && n.emailBody ? { to: n.emailTo, subject: n.emailSubject, body: n.emailBody } : undefined })); },
    async audit(scope) { const s = scoped(scope); const r = await db.query<AuditEvent>(`SELECT a.id,a.created_at AS at,a.actor_id AS "actorId",a.action,a.entity_id AS "parcelId",COALESCE(a.metadata->>'detail','') AS detail FROM audit_events a LEFT JOIN collection_centres c ON c.id=a.collection_centre_id WHERE true${s.sql}`, s.values); return r.rows.map((a) => ({ ...a, at: iso(a.at)! })); },
    async hydrate(scope, strict = true) {
      const [university, campuses, centres, locations, students, staff, parcels, credentials, notifications, audit, collections, proxyRequests, shelfSearches, outbox, legacyAuth] = await Promise.all([fidelity.university(scope?.campusId), this.campuses(scope), this.centres(scope), this.locations(scope), this.students(scope), this.staff(scope), this.parcels(scope), this.credentials(scope), this.notifications(scope), this.audit(scope), fidelity.collections(scope), fidelity.proxyRequests(scope), fidelity.shelfSearches(scope), fidelity.outbox(scope), strict ? fidelity.legacyAuth() : Promise.resolve({ accounts: [], sessions: [] })]);
      const gaps: string[] = [];
      if (credentials.length) gaps.push("pickup credential rotation (plaintext codes are intentionally unavailable)");
      if (outbox.some((row) => !row.recipient || !row.subject || !row.body)) gaps.push("email outbox payload");
      if (strict && gaps.length) throw new Error(`PostgreSQL aggregate hydration refused: ${gaps.join(", ")}`);
      if (strict && outbox.length !== notifications.filter((notification) => notification.email).length) throw new Error("PostgreSQL aggregate hydration refused: email outbox/notification count mismatch");
      if (strict && legacyAuth.accounts.length) throw new Error("PostgreSQL aggregate hydration refused: legacy account credentials require an explicit runtime authentication migration");
      if (strict && credentials.length) throw new Error("PostgreSQL aggregate hydration refused: pickup credential rotation is required before exposing a DemoData code");
      return { version: 0, university, campuses, centres, students, staff, parcels, locations, credentials: [], notifications, collections, proxyRequests, shelfSearches, audit } as DemoData;
    },
    async studentSnapshot(studentUserId, campusId) {
      const own = { studentUserId }, campus = { campusId };
      const [university, campuses, centres, locations, students, parcels, notifications, collections, proxyRequests] = await Promise.all([fidelity.university(campusId), this.campuses(campus), this.centres(campus), this.locations(own), this.students(own), this.parcels(own), this.notifications(own), fidelity.collections(own), fidelity.proxyRequests(own)]);
      // Every per-student list is filtered in SQL; only the campus's centres and the shelves holding the student's parcels are shared.
      return { version: 0, university, campuses, centres, students, staff: [], parcels, locations, credentials: [], notifications, collections, proxyRequests, shelfSearches: [], audit: [] } as DemoData;
    },
  };
}

export async function withReadTransaction<T>(db: PostgresConnection, fn: (context: PostgresTransactionContext) => Promise<T>) { return db.transaction(fn); }
