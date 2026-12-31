import type { DemoData, ID, ParcelStatus } from "../types";
import { availabilityOf, capacityOf, occupancyByLocation } from "./shelf";
import { collectionDeadline, DEFAULT_TIME_ZONE, effectivePolicy, localDate } from "./policy";

/**
 * Operational analytics over an authorised set of centres. Pure: the caller
 * resolves the permitted centres first (see permissions.resolveCentreScope),
 * so nothing outside that scope can contribute to any number.
 *
 * Output never contains student names, emails or student numbers.
 */

export type Granularity = "day" | "week" | "month";

export interface AnalyticsQuery {
  centres: readonly ID[];
  from: Date;
  to: Date;
  granularity?: Granularity;
  status?: ParcelStatus;
  timeZone?: string;
}

export interface AnalyticsExtras {
  failedQrVerifications?: number;
  notifications?: { sent: number; failed: number; pending: number };
}

export interface CentreWorkload {
  centreId: ID;
  centreName: string;
  received: number;
  collected: number;
  waiting: number;
  storedNow: number;
  shelfSlots: number;
  occupancy: number | null;
}

export interface TrendPoint {
  bucket: string;
  received: number;
  ready: number;
  collected: number;
  returned: number;
}

export interface AnalyticsReport {
  /** "synthetic" unless the deployment explicitly classifies its records as operational. */
  dataClassification: "synthetic" | "operational";
  range: { from: string; to: string; timeZone: string; granularity: Granularity };
  totals: {
    received: number;
    processed: number;
    readied: number;
    collected: number;
    returned: number;
    readyNow: number;
    unclaimedNow: number;
    failedQrVerifications: number | null;
  };
  averages: {
    processingMinutes: number | null;
    collectionWaitMinutes: number | null;
    dwellMinutes: number | null;
  };
  notifications: AnalyticsExtras["notifications"] | null;
  centres: CentreWorkload[];
  trend: TrendPoint[];
}

const inRange = (iso: string | undefined, q: AnalyticsQuery) => !!iso && Date.parse(iso) >= q.from.getTime() && Date.parse(iso) <= q.to.getTime();
const mins = (a?: string, b?: string) => (a && b ? Math.max(0, (Date.parse(b) - Date.parse(a)) / 60000) : null);
const avg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 10) / 10 : null;
};

/** Bucket key in the reporting time zone (weeks start on Monday, ISO-style). */
export function bucketOf(at: Date, granularity: Granularity, timeZone: string): string {
  const { date, weekday } = localDate(at, timeZone);
  if (granularity === "month") return date.slice(0, 7);
  if (granularity === "day") return date;
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((weekday + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function buckets(q: AnalyticsQuery, granularity: Granularity, timeZone: string): string[] {
  const out: string[] = [];
  const end = bucketOf(q.to, granularity, timeZone);
  const first = bucketOf(q.from, granularity, timeZone);
  const cursor = new Date(`${granularity === "month" ? `${first}-01` : first}T12:00:00Z`);
  for (let i = 0; i < 400; i++) {
    const key = granularity === "month" ? cursor.toISOString().slice(0, 7) : cursor.toISOString().slice(0, 10);
    if (key > end) break;
    out.push(key);
    if (granularity === "day") cursor.setUTCDate(cursor.getUTCDate() + 1);
    else if (granularity === "week") cursor.setUTCDate(cursor.getUTCDate() + 7);
    else cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return out;
}

export function operationalReport(data: DemoData, q: AnalyticsQuery, now: Date, extras: AnalyticsExtras = {}, dataClassification: AnalyticsReport["dataClassification"] = "synthetic"): AnalyticsReport {
  const timeZone = q.timeZone ?? DEFAULT_TIME_ZONE;
  const granularity = q.granularity ?? "day";
  const scoped = data.parcels.filter((p) => q.centres.includes(p.collectionCentreId));
  const parcels = q.status ? scoped.filter((p) => p.status === q.status) : scoped;
  const received = parcels.filter((p) => inRange(p.receivedAt, q));
  const processed = parcels.filter((p) => inRange(p.processingAt, q));
  const readied = parcels.filter((p) => inRange(p.readyAt, q));
  const collected = parcels.filter((p) => inRange(p.collectedAt, q));
  const returned = parcels.filter((p) => inRange(p.returnedAt, q));
  const readyNow = scoped.filter((p) => p.status === "ready");
  const unclaimed = readyNow.filter((p) => p.readyAt && now.getTime() > collectionDeadline(effectivePolicy(data, p.collectionCentreId, now), new Date(p.readyAt)).getTime());

  const trendKeys = buckets(q, granularity, timeZone);
  const trend = new Map<string, TrendPoint>(trendKeys.map((k) => [k, { bucket: k, received: 0, ready: 0, collected: 0, returned: 0 }]));
  const bump = (iso: string | undefined, field: keyof Omit<TrendPoint, "bucket">) => {
    if (!iso || !inRange(iso, q)) return;
    const point = trend.get(bucketOf(new Date(iso), granularity, timeZone));
    if (point) point[field]++;
  };
  for (const p of parcels) {
    bump(p.receivedAt, "received");
    bump(p.readyAt, "ready");
    bump(p.collectedAt, "collected");
    bump(p.returnedAt, "returned");
  }

  const centres: CentreWorkload[] = q.centres.map((centreId) => {
    const mine = scoped.filter((p) => p.collectionCentreId === centreId);
    const slots = data.locations.filter((l) => l.collectionCentreId === centreId);
    const occupancy = occupancyByLocation(data.parcels);
    const stored = slots.reduce((n, l) => n + availabilityOf(l, occupancy).used, 0);
    const places = slots.reduce((n, l) => n + capacityOf(l), 0);
    return {
      centreId,
      centreName: data.centres.find((c) => c.id === centreId)?.shortName ?? centreId,
      received: mine.filter((p) => inRange(p.receivedAt, q)).length,
      collected: mine.filter((p) => inRange(p.collectedAt, q)).length,
      waiting: mine.filter((p) => p.status === "ready").length,
      storedNow: stored,
      shelfSlots: places,
      occupancy: places ? Math.round((stored / places) * 1000) / 10 : null,
    };
  });

  return {
    dataClassification,
    range: { from: q.from.toISOString(), to: q.to.toISOString(), timeZone, granularity },
    totals: {
      received: received.length,
      processed: processed.length,
      readied: readied.length,
      collected: collected.length,
      returned: returned.length,
      readyNow: readyNow.length,
      unclaimedNow: unclaimed.length,
      failedQrVerifications: extras.failedQrVerifications ?? null,
    },
    averages: {
      processingMinutes: avg(processed.map((p) => mins(p.receivedAt, p.processingAt))),
      collectionWaitMinutes: avg(collected.map((p) => mins(p.readyAt, p.collectedAt))),
      dwellMinutes: avg(collected.concat(returned).map((p) => mins(p.receivedAt, p.collectedAt ?? p.returnedAt))),
    },
    notifications: extras.notifications ?? null,
    centres,
    trend: [...trend.values()],
  };
}

/** De-identified parcel rows for the searchable operations table. */
export interface OperationsRow {
  parcelId: ID;
  trackingNumber: string;
  centreId: ID;
  status: ParcelStatus;
  receivedAt: string;
  readyAt: string | null;
  closedAt: string | null;
  dwellMinutes: number;
  matched: boolean;
}

export function operationsTable(data: DemoData, q: AnalyticsQuery & { search?: string; page?: number; pageSize?: number }, now: Date) {
  const term = q.search?.trim().toUpperCase().replace(/[\s-]+/g, "") ?? "";
  const rows: OperationsRow[] = data.parcels
    .filter((p) => q.centres.includes(p.collectionCentreId) && (!q.status || p.status === q.status) && inRange(p.receivedAt, q))
    .filter((p) => !term || p.trackingNumber.toUpperCase().includes(term))
    .map((p) => {
      const closed = p.collectedAt ?? p.returnedAt ?? null;
      return { parcelId: p.id, trackingNumber: p.trackingNumber, centreId: p.collectionCentreId, status: p.status, receivedAt: p.receivedAt, readyAt: p.readyAt ?? null, closedAt: closed, dwellMinutes: Math.round(mins(p.receivedAt, closed ?? now.toISOString()) ?? 0), matched: !!p.studentId };
    })
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  const pageSize = Math.min(Math.max(1, Math.floor(q.pageSize ?? 25)), 100);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(Math.max(1, Math.floor(q.page ?? 1)), pageCount);
  return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize, pageCount };
}
