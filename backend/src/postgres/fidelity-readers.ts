import { terms } from "../../../frontend/src/lib/organization";
import type { PostgresConnection } from "./connection";
import type { CollectionRecord, ProxyRequest, ShelfSearchAttempt, University } from "../../../frontend/src/lib/types";

export interface ReadScope { campusId?: string; collectionCentreId?: string; /** Rows owned by this student only (readers that have an owner column). */ studentUserId?: string }
export interface LegacyAuthSnapshot {
  accounts: { id: string; email: string; passwordHash: string; role: string; subjectId: string; disabled: boolean }[];
  sessions: { tokenHash: string; accountId: string; createdAt: string; expiresAt: string }[];
}
const date = (v: Date | string | null | undefined): string | undefined => v == null ? undefined : new Date(v).toISOString();
const scopeFilter = (scope?: ReadScope, ownerColumn?: string) => {
  if (scope?.studentUserId) {
    if (!ownerColumn) throw new Error(terms("This reader has no student scope."));
    return { clause: ` AND ${ownerColumn}=$1`, params: [scope.studentUserId] };
  }
  if (scope?.campusId && scope.collectionCentreId) return { clause: " AND c.campus_id=$1 AND c.id=$2", params: [scope.campusId,scope.collectionCentreId] };
  if (scope?.campusId) return { clause: " AND c.campus_id=$1", params: [scope.campusId] };
  if (scope?.collectionCentreId) return { clause: " AND c.id=$1", params: [scope.collectionCentreId] };
  return { clause: "",params: [] as string[] };
};

/** Additive read-only helpers. Not imported by the active SQLite Store. */
export function createFidelityReaders(db: PostgresConnection) {
  return {
    async legacyAuth(): Promise<LegacyAuthSnapshot> {
      const accounts = await db.query<LegacyAuthSnapshot["accounts"][number]>(`SELECT id,email,password_hash AS "passwordHash",role,subject_id AS "subjectId",disabled FROM legacy_auth_accounts ORDER BY id`);
      const sessions = await db.query<LegacyAuthSnapshot["sessions"][number]>(`SELECT token_hash AS "tokenHash",account_id AS "accountId",created_at AS "createdAt",expires_at AS "expiresAt" FROM legacy_auth_sessions ORDER BY token_hash`);
      return { accounts: accounts.rows, sessions: sessions.rows.map((row) => ({ ...row, createdAt: date(row.createdAt)!, expiresAt: date(row.expiresAt)! })) };
    },
    /** The viewer's university (via their campus); without a campus only a single-university database is unambiguous. */
    async university(campusId?: string): Promise<University> {
      const { rows } = campusId
        ? await db.query<{id:string;name:string;shortName:string;emailDomain:string}>('SELECT u.id,u.name,u.code AS "shortName",u.email_domain AS "emailDomain" FROM universities u JOIN campuses c ON c.university_id=u.id WHERE c.id=$1', [campusId])
        : await db.query<{id:string;name:string;shortName:string;emailDomain:string}>('SELECT id,name,code AS "shortName",email_domain AS "emailDomain" FROM universities');
      if (rows.length !== 1) throw new Error(terms("Legacy snapshot requires exactly one university"));
      return rows[0];
    },
    async collections(scope?: ReadScope): Promise<CollectionRecord[]> {
      const s = scopeFilter(scope, "h.student_user_id");
      const { rows } = await db.query<CollectionRecord>(
        `SELECT h.id,h.parcel_id AS "parcelId",h.credential_id AS "credentialId",
          h.student_user_id AS "studentId",h.staff_user_id AS "staffId",h.identity_method AS "identityMethod",
          h.proxy_name AS "proxyName",h.proxy_authorization_ref AS "proxyAuthorizationRef",
          h.storage_location_label AS "storageLocationLabel",h.collected_at AS "collectedAt"
          FROM handover_records h JOIN collection_centres c ON c.id=h.collection_centre_id
          WHERE TRUE${s.clause}`,s.params);
      return rows.map(r => ({...r,collectedAt:date(r.collectedAt)!}));
    },
    async proxyRequests(scope?: ReadScope): Promise<ProxyRequest[]> {
      const s = scopeFilter(scope, "q.student_user_id");
      const { rows } = await db.query<ProxyRequest>(
        `SELECT q.id,q.parcel_id AS "parcelId",q.student_user_id AS "studentId",
          q.proxy_name AS "proxyName",q.identity_details AS "identityDetails",
          q.expires_at AS "expiresAt",q.status,q.created_at AS "createdAt",
          q.reviewed_by AS "reviewedBy",q.reviewed_at AS "reviewedAt",
          q.rejection_reason AS "rejectionReason",q.cancelled_at AS "cancelledAt",
          q.used_at AS "usedAt",q.collection_id AS "collectionId"
          FROM proxy_requests q JOIN parcels p ON p.id=q.parcel_id
          JOIN collection_centres c ON c.id=p.collection_centre_id WHERE TRUE${s.clause}`,s.params);
      // The authorization code is deliberately not reconstructed from its hash.
      if (rows.some(r => !r.createdAt)) throw new Error("Legacy proxy createdAt missing");
      return rows.map(r => ({...r,expiresAt:date(r.expiresAt)!,createdAt:date(r.createdAt)!,reviewedAt:date(r.reviewedAt),cancelledAt:date(r.cancelledAt),usedAt:date(r.usedAt)}));
    },
    async shelfSearches(scope?: ReadScope): Promise<ShelfSearchAttempt[]> {
      const s = scopeFilter(scope);
      const { rows } = await db.query<ShelfSearchAttempt>(
        `SELECT ss.id,ss.parcel_id AS "parcelId",ss.staff_user_id AS "staffId",
          ss.started_at AS "startedAt",ss.found,ss.searched_location_id AS "searchedLocationId",ss.note
          FROM shelf_search_attempts ss JOIN parcels p ON p.id=ss.parcel_id
          JOIN collection_centres c ON c.id=p.collection_centre_id WHERE TRUE${s.clause}`,s.params);
      return rows.map(r => ({...r,startedAt:date(r.startedAt)!}));
    },
    async outbox(scope?: ReadScope) {
      const s = scopeFilter(scope);
      const { rows } = await db.query(
        `SELECT e.id,e.notification_id,e.legacy_notification_id,e.recipient,e.subject,e.body,
          e.status,e.attempts,e.next_attempt_at,e.last_error,e.created_at,e.sent_at
          FROM email_outbox e LEFT JOIN notifications n ON n.id=e.notification_id
          LEFT JOIN parcels p ON p.id=n.parcel_id LEFT JOIN collection_centres c ON c.id=p.collection_centre_id
          WHERE TRUE${s.clause}`,s.params);
      return rows;
    }
  };
}
