import type { PostgresConnection } from "./connection";

const sizeOf = (value?: string) => Math.min(100, Math.max(1, Number(value) || 25));
const pageOf = (value?: string) => Math.max(1, Number(value) || 1);

export async function collectionsPage(db: PostgresConnection, centreId: string, opts: { q?: string; method?: string; page?: string; pageSize?: string }) {
  const page = pageOf(opts.page); const pageSize = sizeOf(opts.pageSize); const offset = (page - 1) * pageSize;
  const values: unknown[] = [centreId]; const filters = ["h.collection_centre_id=$1"];
  if (opts.method) { values.push(opts.method); filters.push(`h.identity_method=$${values.length}`); }
  if (opts.q?.trim()) { values.push(`%${opts.q.trim()}%`); filters.push(`(p.tracking_number ILIKE $${values.length} OR COALESCE(u.display_name,'') ILIKE $${values.length} OR COALESCE(sp.student_number,'') ILIKE $${values.length})`); }
  const where = filters.join(" AND ");
  const total = await db.query<{ count: string }>(`SELECT count(*)::text AS count FROM handover_records h JOIN parcels p ON p.id=h.parcel_id JOIN users u ON u.id=h.student_user_id LEFT JOIN student_profiles sp ON sp.user_id=u.id WHERE ${where}`, values);
  values.push(offset, pageSize);
  const rows = await db.query(`SELECT jsonb_build_object('id',h.id,'parcelId',h.parcel_id,'credentialId',h.credential_id,'studentId',h.student_user_id,'staffId',h.staff_user_id,'identityMethod',h.identity_method,'proxyName',h.proxy_name,'proxyAuthorizationRef',h.proxy_authorization_ref,'collectedAt',h.collected_at,'storageLocationLabel',h.storage_location_label) AS record,p.tracking_number AS "trackingNumber",p.courier,COALESCE(u.display_name,'') AS "studentName",COALESCE(sp.student_number,'') AS "studentNumber",COALESCE(st.display_name,'') AS "staffName" FROM handover_records h JOIN parcels p ON p.id=h.parcel_id JOIN users u ON u.id=h.student_user_id LEFT JOIN student_profiles sp ON sp.user_id=u.id LEFT JOIN users st ON st.id=h.staff_user_id WHERE ${where} ORDER BY h.collected_at DESC,h.id DESC OFFSET $${values.length - 1} LIMIT $${values.length}`, values);
  const totalCount = Number(total.rows[0]?.count ?? 0); return { items: rows.rows, total: totalCount, page, pageSize, pageCount: Math.max(1, Math.ceil(totalCount / pageSize)) };
}

export async function activityPage(db: PostgresConnection, centreId: string, opts: { q?: string; action?: string; page?: string; pageSize?: string }) {
  const page = pageOf(opts.page); const pageSize = sizeOf(opts.pageSize); const offset = (page - 1) * pageSize;
  const values: unknown[] = [centreId]; const filters = ["a.collection_centre_id=$1"];
  if (opts.action) { values.push(opts.action); filters.push(`a.action=$${values.length}`); }
  if (opts.q?.trim()) { values.push(`%${opts.q.trim()}%`); filters.push(`p.tracking_number ILIKE $${values.length}`); }
  const where = filters.join(" AND ");
  const total = await db.query<{ count: string }>(`SELECT count(*)::text AS count FROM audit_events a LEFT JOIN parcels p ON p.id=a.entity_id AND a.entity_type='parcel' WHERE ${where}`, values);
  values.push(offset, pageSize);
  const rows = await db.query(`SELECT jsonb_build_object('id',a.id,'at',a.created_at,'actorId',a.actor_id,'action',a.action,'entityType',a.entity_type,'entityId',a.entity_id,'metadata',a.metadata) AS event,p.tracking_number AS "trackingNumber",COALESCE(actor.display_name,CASE WHEN a.actor_id='system' THEN 'System' ELSE 'Staff' END) AS "actorName" FROM audit_events a LEFT JOIN parcels p ON p.id=a.entity_id AND a.entity_type='parcel' LEFT JOIN users actor ON actor.id=a.actor_id WHERE ${where} ORDER BY a.created_at DESC,a.id DESC OFFSET $${values.length - 1} LIMIT $${values.length}`, values);
  const totalCount = Number(total.rows[0]?.count ?? 0); return { items: rows.rows, total: totalCount, page, pageSize, pageCount: Math.max(1, Math.ceil(totalCount / pageSize)) };
}
