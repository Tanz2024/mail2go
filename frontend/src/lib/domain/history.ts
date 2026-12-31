import type { AuditEvent, CollectionRecord, DemoData, ID } from "../types";
import { normaliseTracking } from "./format";

/**
 * Paged, centre-scoped history (pure; used by the API and by the local demo).
 * Newest first; filtering happens before paging so totals are exact.
 */

export const HISTORY_PAGE_SIZE = 25;
export const HISTORY_MAX_PAGE_SIZE = 100;

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export interface CollectionRow {
  record: CollectionRecord;
  trackingNumber: string;
  courier: string;
  studentName: string;
  studentNumber: string;
  staffName: string;
}

export interface ActivityRow {
  event: AuditEvent;
  trackingNumber: string | null;
  actorName: string;
}

function paginate<T>(rows: T[], page = 1, pageSize = HISTORY_PAGE_SIZE): Page<T> {
  const size = Math.min(Math.max(1, Math.floor(pageSize) || HISTORY_PAGE_SIZE), HISTORY_MAX_PAGE_SIZE);
  const pageCount = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pageCount);
  return { items: rows.slice((current - 1) * size, current * size), total: rows.length, page: current, pageSize: size, pageCount };
}

/** Parcel ids that belong to a centre (undefined centre = all, for the demo without a staff record). */
function centreParcels(data: DemoData, centreId: ID | undefined) {
  return new Set(data.parcels.filter((p) => !centreId || p.collectionCentreId === centreId).map((p) => p.id));
}

export function pageCollections(
  data: DemoData,
  centreId: ID | undefined,
  opts: { q?: string; method?: string; page?: number; pageSize?: number } = {},
): Page<CollectionRow> {
  const parcels = centreParcels(data, centreId);
  const q = opts.q?.trim().toLowerCase() ?? "";
  const qTracking = normaliseTracking(q).toLowerCase();
  const rows = data.collections
    .filter((c) => parcels.has(c.parcelId))
    .filter((c) => !opts.method || c.identityMethod === opts.method)
    .map((record): CollectionRow => {
      const parcel = data.parcels.find((p) => p.id === record.parcelId);
      const student = data.students.find((s) => s.id === record.studentId);
      return {
        record,
        trackingNumber: parcel?.trackingNumber ?? "",
        courier: parcel?.courier ?? "",
        studentName: student?.name ?? "",
        studentNumber: student?.studentNumber ?? "",
        staffName: data.staff.find((s) => s.id === record.staffId)?.name ?? "",
      };
    })
    .filter((r) => !q || r.trackingNumber.toLowerCase().includes(qTracking) || r.studentName.toLowerCase().includes(q) || r.studentNumber.includes(q))
    .sort((a, b) => b.record.collectedAt.localeCompare(a.record.collectedAt) || b.record.id.localeCompare(a.record.id));
  return paginate(rows, opts.page, opts.pageSize);
}

export function pageActivity(
  data: DemoData,
  centreId: ID | undefined,
  opts: { q?: string; action?: string; parcelId?: string; page?: number; pageSize?: number } = {},
): Page<ActivityRow> {
  const parcels = centreParcels(data, centreId);
  const centreStaff = new Set(data.staff.filter((s) => !centreId || s.collectionCentreId === centreId).map((s) => s.id));
  const q = normaliseTracking(opts.q ?? "");
  const rows = data.audit
    // Parcel events for this centre; non-parcel events by this centre's staff or the system.
    .filter((a) => (a.parcelId ? parcels.has(a.parcelId) : a.actorId === "system" || centreStaff.has(a.actorId)))
    .filter((a) => !opts.parcelId || a.parcelId === opts.parcelId)
    .filter((a) => !opts.action || a.action === opts.action)
    .map((event): ActivityRow => {
      const parcel = event.parcelId ? data.parcels.find((p) => p.id === event.parcelId) : undefined;
      const actorName = event.actorId === "system" ? "System" : (data.staff.find((s) => s.id === event.actorId)?.name ?? data.students.find((s) => s.id === event.actorId)?.preferredName ?? "Staff");
      return { event, trackingNumber: parcel?.trackingNumber ?? null, actorName };
    })
    .filter((r) => !q || (r.trackingNumber ?? "").includes(q))
    .sort((a, b) => b.event.at.localeCompare(a.event.at) || b.event.id.localeCompare(a.event.id));
  return paginate(rows, opts.page, opts.pageSize);
}
