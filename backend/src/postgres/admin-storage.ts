import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AUDIT_EXPORT_MAX_ROWS, AUDIT_PAGE_MAX, buildAuditExport, redactDetail, type AuditQuery, type UnifiedAuditRecord } from "../../../frontend/src/lib/domain/audit-export";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";

const id = (prefix: string) => `${prefix}_${randomBytes(12).toString("hex")}`;
const eventHash = (value: string) => createHash("sha256").update(value).digest("hex");

export type StorageAdminInput = {
  centreId?: string;
  kind?: "individual_slot" | "shared_shelf";
  rack?: string;
  level?: number;
  slot?: number;
  size?: string;
  capacity?: number;
  label?: string;
};

export async function hasPermission(db: PostgresConnection, userId: string, permission: string, centreId: string): Promise<boolean> {
  const result = await db.query<{ allowed: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM permission_grants pg
    JOIN collection_centres cc ON cc.id=$3
    JOIN campuses cp ON cp.id=cc.campus_id
    WHERE pg.user_id=$1 AND pg.permission=$2 AND pg.revoked_at IS NULL
      AND ((pg.scope_type='centre' AND pg.scope_id=cc.id)
        OR (pg.scope_type='campus' AND pg.scope_id=cp.id)
        OR (pg.scope_type='university' AND pg.scope_id=cp.university_id))
  ) AS allowed`, [userId, permission, centreId]);
  return !!result.rows[0]?.allowed;
}

async function audit(tx: PostgresTransactionContext, actorId: string, centreId: string, action: string, entityId: string, before: unknown, after: unknown, entityType = "storage_location") {
  const metadata = { before, after };
  await tx.query(`INSERT INTO audit_events (id,actor_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash)
    VALUES ($1,$2,$3,$4,$8,$5,$6::jsonb,$7)`, [id("audit"), actorId, centreId, action, entityId, JSON.stringify(metadata), eventHash(`${actorId}:${centreId}:${action}:${entityId}:${JSON.stringify(metadata)}`), entityType]);
}

function validateCreate(input: StorageAdminInput) {
  if (!input.centreId || !input.kind || !input.rack || !Number.isInteger(input.level) || !input.size) throw new Error("Invalid storage details.");
  if (!/^[A-Za-z0-9]{1,4}$/.test(input.rack)) throw new Error("Use a short rack name.");
  if (input.level! < 1 || input.level! > 20) throw new Error("Level must be 1 or more.");
  if (input.kind === "individual_slot" && !Number.isInteger(input.slot)) throw new Error("Choose a slot number.");
  if (input.kind === "shared_shelf" && (!Number.isInteger(input.capacity) || input.capacity! < 1 || input.capacity! > 200)) throw new Error("Shared shelf capacity is invalid.");
  if (input.kind === "individual_slot" && (input.slot! < 1 || input.slot! > 99)) throw new Error("Slot number is invalid.");
  if (input.label && input.label.trim().length > 40) throw new Error("Label is too long.");
}

export async function createStorage(db: PostgresConnection, actorId: string, input: StorageAdminInput) {
  validateCreate(input);
  const centreId = input.centreId!;
  const rack = input.rack!.toUpperCase();
  const slot = input.kind === "shared_shelf" ? 0 : input.slot!;
  const locationId = `${centreId}:${rack}-${String(input.level).padStart(2, "0")}-${input.kind === "shared_shelf" ? "shared" : String(slot).padStart(2, "0")}`;
  return db.transaction(async (tx) => {
    const centre = await tx.query(`SELECT id FROM collection_centres WHERE id=$1`, [centreId]);
    if (!centre.rows[0]) throw new Error("Collection centre not found.");
    const existing = await tx.query(`SELECT id FROM storage_locations WHERE id=$1 OR (collection_centre_id=$2 AND rack=$3 AND level=$4 AND slot=$5)`, [locationId, centreId, rack, input.level, slot]);
    if (existing.rows[0]) throw new Error("Storage location already exists.");
    const row = await tx.query(`INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,active,storage_kind,capacity,label)
      VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,$9)
      RETURNING id,collection_centre_id AS "collectionCentreId",rack,level,slot,size_class AS size,active,storage_kind AS kind,capacity,label`, [locationId, centreId, rack, input.level, slot, input.size, input.kind, input.kind === "shared_shelf" ? input.capacity : 1, input.label?.trim() || null]);
    await audit(tx, actorId, centreId, "storage.created", locationId, null, row.rows[0]);
    return { location: row.rows[0] };
  });
}

export async function updateStorage(db: PostgresConnection, actorId: string, idValue: string, input: { label?: string | null; capacity?: number; disabled?: boolean }) {
  return db.transaction(async (tx) => {
    const current = await tx.query<any>(`SELECT sl.*,cc.id AS centre_id FROM storage_locations sl JOIN collection_centres cc ON cc.id=sl.collection_centre_id WHERE sl.id=$1 FOR UPDATE`, [idValue]);
    const before = current.rows[0];
    if (!before) throw new Error("Storage location not found.");
    if (input.capacity !== undefined && (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 200)) throw new Error("Capacity is invalid.");
    if (input.capacity !== undefined && before.storage_kind === "individual_slot") throw new Error("Individual slots always hold one parcel.");
    const used = await tx.query<{ n: string }>(`SELECT count(*) AS n FROM parcels WHERE storage_location_id=$1 AND status NOT IN ('collected','returned')`, [idValue]);
    if (input.capacity !== undefined && input.capacity < Number(used.rows[0].n)) throw new Error(`Capacity can't be below current occupancy (${used.rows[0].n}).`);
    const label = input.label === undefined ? before.label : (input.label?.trim() || null);
    const active = input.disabled === undefined ? before.active : !input.disabled;
    const capacity = input.capacity ?? before.capacity;
    const row = await tx.query(`UPDATE storage_locations SET label=$2,capacity=$3,active=$4 WHERE id=$1
      RETURNING id,collection_centre_id AS "collectionCentreId",rack,level,slot,size_class AS size,active,storage_kind AS kind,capacity,label`, [idValue, label, capacity, active]);
    await audit(tx, actorId, before.collection_centre_id, "storage.updated", idValue, { label: before.label, active: before.active, capacity: before.capacity, kind: before.storage_kind, occupancy: Number(used.rows[0].n) }, row.rows[0]);
    return { location: row.rows[0] };
  });
}

export async function pageStorage(db: PostgresConnection, centreId: string, query: { rack?: string; kind?: string; status?: string; search?: string; page?: number; pageSize?: number }) {
  const values: unknown[] = [centreId]; const where = ["sl.collection_centre_id=$1"]; const add = (sql: string, value: unknown) => { values.push(value); where.push(sql.replace("$X", `$${values.length}`)); };
  if (query.rack) add("sl.rack=$X", query.rack);
  if (query.kind) add("sl.storage_kind=$X", query.kind);
  if (query.status === "disabled") where.push("NOT sl.active");
  if (query.status === "full") where.push("sl.active AND occ.used >= sl.capacity");
  if (query.status === "available") where.push("sl.active AND occ.used < sl.capacity");
  if (query.search) { values.push(`%${query.search}%`); const n = values.length; where.push(`(sl.id ILIKE $${n} OR COALESCE(sl.label,'') ILIKE $${n} OR EXISTS (SELECT 1 FROM parcels sp WHERE sp.storage_location_id=sl.id AND sp.tracking_number ILIKE $${n}))`); }
  const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize ?? 25))); const page = Math.max(1, Math.floor(query.page ?? 1));
  const base = `FROM storage_locations sl LEFT JOIN LATERAL (SELECT count(*)::int AS used FROM parcels p WHERE p.storage_location_id=sl.id AND p.status NOT IN ('collected','returned')) occ ON true WHERE ${where.join(" AND ")}`;
  const count = await db.query<{ total: string }>(`SELECT count(*)::int AS total ${base}`, values);
  const total = Number(count.rows[0]?.total ?? 0); const pages = Math.max(1, Math.ceil(total / pageSize)); const actualPage = Math.min(page, pages);
  const rows = await db.query(`SELECT sl.id,sl.collection_centre_id AS "collectionCentreId",sl.rack,sl.level,sl.slot,sl.size_class AS size,sl.active,NOT sl.active AS disabled,sl.storage_kind AS kind,sl.capacity,sl.label,occ.used AS occupancy,CASE WHEN sl.active AND occ.used < sl.capacity THEN sl.capacity-occ.used ELSE 0 END AS available,COALESCE((SELECT json_agg(json_build_object('id',p.id,'trackingNumber',p.tracking_number,'status',p.status) ORDER BY p.tracking_number) FROM parcels p WHERE p.storage_location_id=sl.id AND p.status NOT IN ('collected','returned')),'[]'::json) AS parcels ${base} ORDER BY sl.rack,sl.level,sl.slot OFFSET $${values.length+1} LIMIT $${values.length+2}`, [...values, (actualPage-1)*pageSize, pageSize]);
  const racks = await db.query(`SELECT sl.rack,count(*)::int AS locations,sum(occ.used)::int AS used,sum(sl.capacity)::int AS capacity,count(*) FILTER (WHERE sl.storage_kind='shared_shelf')::int AS "sharedShelves" ${base} GROUP BY sl.rack ORDER BY sl.rack`, values);
  const totals = await db.query(`SELECT COALESCE(sum(occ.used),0)::int AS used,COALESCE(sum(sl.capacity),0)::int AS capacity ${base}`, values);
  return { items: rows.rows.map((r) => ({ ...r, code: `${r.rack}-${String(r.level).padStart(2, "0")}-${r.slot === 0 ? "shared" : String(r.slot).padStart(2, "0")}`, description: `${r.kind === "shared_shelf" ? "Shared shelf" : "Individual slot"} · ${r.rack} · level ${r.level}`, availability: { used: Number(r.occupancy), capacity: Number(r.capacity), remaining: Number(r.available), full: r.active && Number(r.occupancy) >= Number(r.capacity) }, parcels: r.parcels ?? [] })), total, page: actualPage, pageSize, pageCount: pages, racks: racks.rows, totals: totals.rows[0] };
}

// Who and what is recorded by id; names, addresses and contact details never leave through the audit log.
const PERSONAL_KEY = /name|email|address|phone|recipient/i;

/** Metadata as readable text. The shared redaction rules (codes, tokens, long numbers) are applied afterwards. */
function auditDetail(metadata: unknown): string {
  if (!metadata || typeof metadata !== "object") return "";
  return Object.entries(metadata as Record<string, unknown>)
    .filter(([key, value]) => value !== null && value !== undefined && value !== "" && !PERSONAL_KEY.test(key))
    .map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value, (k, v) => (PERSONAL_KEY.test(k) ? undefined : v)) : String(value)}`)
    .join("; ");
}

/** Filtered in the database, so totals and page numbers describe the search and not the whole log. */
async function auditRows(db: PostgresConnection, q: AuditQuery, limit: number, offset: number) {
  const prefixes = (q.actions ?? []).filter((a) => a.endsWith(".")), exact = (q.actions ?? []).filter((a) => !a.endsWith("."));
  const rows = await db.query<{ id: string; at: Date; actorId: string | null; action: string; entityType: string; entityId: string | null; centreId: string | null; metadata: unknown; total: string }>(
    `SELECT id,created_at AS at,actor_id AS "actorId",action,entity_type AS "entityType",entity_id AS "entityId",collection_centre_id AS "centreId",metadata,count(*) OVER () AS total
       FROM audit_events
      WHERE (collection_centre_id=ANY($1::text[]) OR ($2::boolean AND collection_centre_id IS NULL))
        AND ($3::timestamptz IS NULL OR created_at>=$3) AND ($4::timestamptz IS NULL OR created_at<=$4)
        AND ($5::text IS NULL OR (entity_type='parcel')=($5='operations'))
        AND ((cardinality($6::text[])=0 AND cardinality($7::text[])=0) OR action=ANY($6::text[]) OR EXISTS (SELECT 1 FROM unnest($7::text[]) p WHERE starts_with(action,p)))
      ORDER BY created_at DESC,id DESC OFFSET $8 LIMIT $9`,
    [q.centres, !!q.includeUnscoped, q.from ?? null, q.to ?? null, q.source ?? null, exact, prefixes, offset, limit]);
  const records: UnifiedAuditRecord[] = rows.rows.map((r) => ({ id: r.id, at: r.at.toISOString(), source: r.entityType === "parcel" ? "operations" : "security", action: r.action, actorId: r.actorId ?? "system", centreId: r.centreId, parcelId: r.entityType === "parcel" ? r.entityId : null, detail: auditDetail(r.metadata) }));
  return { records, total: Number(rows.rows[0]?.total ?? 0) };
}

export async function auditPage(db: PostgresConnection, q: AuditQuery) {
  const pageSize = Math.min(AUDIT_PAGE_MAX, Math.max(1, Math.floor(q.pageSize || 50))), page = Math.max(1, Math.floor(q.page || 1));
  const { records, total } = await auditRows(db, q, pageSize, (page - 1) * pageSize);
  return { items: records.map((r) => ({ ...r, detail: redactDetail(r.detail) })), total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Bounded and redacted. The export is recorded in the audit log before any data leaves. */
export async function auditExport(db: PostgresConnection, actorId: string, q: AuditQuery, format: "csv" | "json") {
  const { records } = await auditRows(db, q, AUDIT_EXPORT_MAX_ROWS + 1, 0);
  const result = buildAuditExport(records, q, { exportId: `exp-${randomUUID()}`, generatedAt: new Date().toISOString(), generatedBy: actorId });
  await db.transaction(async (tx) => {
    for (const centreId of q.centres) await audit(tx, actorId, centreId, "audit.exported", result.metadata.exportId, null, { rows: result.metadata.rowCount, truncated: result.metadata.truncated, format }, "audit_export");
  });
  return result;
}
