import { terms, tt } from "../../../frontend/src/lib/organization";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import type { TrustedScope } from "./parcel-workflows";

const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const codeKey = () => {
  const raw = process.env.UNIMAIL_PROXY_CODE_KEY;
  if (!raw) throw new Error("Proxy approval codes are not configured.");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("UNIMAIL_PROXY_CODE_KEY must decode to 32 bytes.");
  return key;
};
const encryptCode = (value: string) => {
  const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", codeKey(), iv);
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${body.toString("base64url")}`;
};
const decryptCode = (value: string | null | undefined) => {
  if (!value) return undefined;
  try {
    const [version, ivText, tagText, bodyText] = value.split(":"); if (version !== "v1" || !ivText || !tagText || !bodyText) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", codeKey(), Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(bodyText, "base64url")), decipher.final()]).toString("utf8");
  } catch { return undefined; }
};

export type ProxyStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled" | "used";
export interface ProxyRow { id: string; parcelId: string; studentId: string; proxyName: string; identityDetails?: string; authorizationCode?: string; expiresAt: string; status: ProxyStatus; reviewedBy?: string; reviewedAt?: string; rejectionReason?: string; cancelledAt?: string; usedAt?: string; collectionId?: string; trackingNumber?: string; studentName?: string; }

const map = (r: any): ProxyRow => ({ id: r.id, parcelId: r.parcelId, studentId: r.studentId, proxyName: r.proxyName, identityDetails: r.identityDetails ?? undefined, authorizationCode: decryptCode(r.authorizationCodeCiphertext), expiresAt: new Date(r.expiresAt).toISOString(), status: new Date(r.expiresAt) <= new Date() && ["pending", "approved"].includes(r.status) ? "expired" : r.status, reviewedBy: r.reviewedBy ?? undefined, reviewedAt: r.reviewedAt ? new Date(r.reviewedAt).toISOString() : undefined, rejectionReason: r.rejectionReason ?? undefined, cancelledAt: r.cancelledAt ? new Date(r.cancelledAt).toISOString() : undefined, usedAt: r.usedAt ? new Date(r.usedAt).toISOString() : undefined, collectionId: r.collectionId ?? undefined, trackingNumber: r.trackingNumber ?? undefined, studentName: r.studentName ?? undefined });

async function scopeParcel(tx: PostgresConnection | PostgresTransactionContext, scope: TrustedScope, parcelId: string, studentId?: string) {
  const r = await tx.query<{ id: string; student_user_id: string; collection_centre_id: string; campus_id: string; status: string; tracking_number: string }>(`SELECT p.id,p.student_user_id,p.collection_centre_id,c.campus_id,p.status,p.tracking_number FROM parcels p JOIN collection_centres c ON c.id=p.collection_centre_id WHERE p.id=$1`, [parcelId]);
  const p = r.rows[0];
  if (!p || p.campus_id !== scope.campusId || (scope.collectionCentreId && p.collection_centre_id !== scope.collectionCentreId) || (studentId && p.student_user_id !== studentId)) throw new Error("Parcel is outside the authorized scope.");
  return p;
}

const select = `SELECT q.id,q.parcel_id AS "parcelId",q.student_user_id AS "studentId",q.proxy_name AS "proxyName",q.identity_details AS "identityDetails",q.authorization_code_ciphertext AS "authorizationCodeCiphertext",q.expires_at AS "expiresAt",q.status,q.reviewed_by AS "reviewedBy",q.reviewed_at AS "reviewedAt",q.rejection_reason AS "rejectionReason",q.cancelled_at AS "cancelledAt",q.used_at AS "usedAt",q.collection_id AS "collectionId",p.tracking_number AS "trackingNumber",u.display_name AS "studentName",u.email AS "studentEmail" FROM proxy_requests q JOIN parcels p ON p.id=q.parcel_id JOIN users u ON u.id=q.student_user_id`;

export async function listStudentProxyRequests(db: PostgresConnection, scope: TrustedScope) { const r = await db.query(`${select} WHERE q.student_user_id=$1 ORDER BY q.created_at DESC`, [scope.actorId]); return r.rows.map(map); }
export async function listStaffProxyRequests(db: PostgresConnection, scope: TrustedScope) { const r = await db.query(`${select} JOIN collection_centres c ON c.id=p.collection_centre_id WHERE c.campus_id=$1 AND c.id=$2 ORDER BY q.created_at DESC`, [scope.campusId, scope.collectionCentreId]); return r.rows.map(map); }

export async function createProxyRequest(db: PostgresConnection, scope: TrustedScope, input: { parcelId: string; proxyName: string; identityDetails?: string; expiresAt: string }) {
  if (scope.role !== "student") throw new Error(terms("Student authorization required."));
  const parcel = await scopeParcel(db, scope, input.parcelId, scope.actorId);
  if (parcel.status !== "ready") throw new Error("A proxy can only be authorised for a parcel ready for collection.");
  const expires = new Date(input.expiresAt); if (!input.proxyName.trim() || !Number.isFinite(expires.getTime()) || expires <= new Date() || expires.getTime() > Date.now() + 30 * 86400000) throw new Error("Proxy details or expiry are invalid.");
  return db.transaction(async (tx) => {
    const active = await tx.query(`SELECT 1 FROM proxy_requests WHERE parcel_id=$1 AND status IN ('pending','approved') AND expires_at>now()`, [input.parcelId]);
    if (active.rows[0]) throw new Error("An active collection permission already exists for this parcel.");
    const requestId = id("proxy");
    await tx.query(`INSERT INTO proxy_requests (id,parcel_id,student_user_id,proxy_name,identity_details,expires_at,status,created_at) VALUES ($1,$2,$3,$4,$5,$6,'pending',now())`, [requestId, input.parcelId, scope.actorId, input.proxyName.trim(), input.identityDetails?.trim() || null, expires]);
    await tx.query(`INSERT INTO audit_events (id,actor_id,campus_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,$2,$3,$4,'proxy.requested','parcel',$5,$6::jsonb,$7)`, [id("audit"), scope.actorId, scope.campusId, parcel.collection_centre_id, input.parcelId, JSON.stringify({ proxyName: input.proxyName.trim() }), hash(requestId)]);
    const row = await tx.query(`${select} WHERE q.id=$1`, [requestId]); return { request: map(row.rows[0]) };
  });
}

export async function cancelProxyRequest(db: PostgresConnection, scope: TrustedScope, requestId: string) { return db.transaction(async (tx) => { const row = await tx.query(`${select} WHERE q.id=$1 AND q.student_user_id=$2 FOR UPDATE`, [requestId, scope.actorId]); if (!row.rows[0]) throw new Error("Proxy request not found."); if (!["pending", "approved"].includes(row.rows[0].status)) throw new Error("Only a pending or approved permission can be cancelled."); await tx.query(`UPDATE proxy_requests SET status='cancelled',cancelled_at=now(),authorization_code_hash=NULL,authorization_code_ciphertext=NULL WHERE id=$1`, [requestId]); const out = await tx.query(`${select} WHERE q.id=$1`, [requestId]); return { request: map(out.rows[0]) }; }); }

export async function reviewProxyRequest(db: PostgresConnection, scope: TrustedScope, requestId: string, input: { status: "approved" | "rejected"; reason?: string }) { if (scope.role !== "staff") throw new Error("Staff authorization required."); return db.transaction(async (tx) => { const row = await tx.query(`${select} JOIN collection_centres c ON c.id=p.collection_centre_id WHERE q.id=$1 AND c.campus_id=$2 AND c.id=$3 FOR UPDATE`, [requestId, scope.campusId, scope.collectionCentreId]); if (!row.rows[0]) throw new Error("Proxy request not found."); if (row.rows[0].status !== "pending") throw new Error("This proxy request has already been reviewed."); if (input.status === "rejected" && !input.reason?.trim()) throw new Error("Enter a reason when rejecting a proxy request."); const code = input.status === "approved" ? randomBytes(8).toString("hex").toUpperCase() : null; await tx.query(`UPDATE proxy_requests SET status=$2,reviewed_by=$3,reviewed_at=now(),rejection_reason=$4,authorization_code_hash=$5,authorization_code_ciphertext=$6 WHERE id=$1`, [requestId, input.status, scope.actorId, input.status === "rejected" ? input.reason?.trim() : null, code ? hash(code) : null, code ? encryptCode(code) : null]); const notificationId = id("ntf"); const title = input.status === "approved" ? "Collection permission approved" : "Collection permission not approved"; const message = input.status === "approved" ? `${row.rows[0].proxyName} may collect parcel ${row.rows[0].trackingNumber}. Approval code: ${code}. Share it only with the collector, who must bring photo ID.` : `Your collection request was not approved${input.reason ? `: ${input.reason.trim()}` : "."}`; await tx.query(`INSERT INTO notifications (id,student_user_id,parcel_id,kind,title,message) VALUES ($1,$2,$3,$4,$5,$6)`, [notificationId, row.rows[0].studentId, row.rows[0].parcelId, `proxy_${input.status}`, title, message]); if (row.rows[0].studentEmail) { const key = `proxy:${requestId}:${input.status}`; await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,$2,$3,$4,$5,'pending',0,now(),$6,now()) ON CONFLICT DO NOTHING`, [id("outbox"), notificationId, row.rows[0].studentEmail, tt`Mail2Go — ${title}`, message, key]); } const out = await tx.query(`${select} WHERE q.id=$1`, [requestId]); return { request: map(out.rows[0]), approvalCode: undefined }; }); }
