import type { DemoData, Parcel, ParcelStatus } from "../../frontend/src/lib/types";

export type QueueCategory = "match" | "hold" | "processing" | "verify" | "ready" | "overdue";

export interface QueueTask {
  id: string;
  trackingNumber: string;
  recipient: string | null;
  labelName: string;
  status: ParcelStatus;
  category: QueueCategory;
  location: string | null;
  receivedAt: string;
  readyAt: string | null;
  updatedAt: string;
  action: string;
}

const categories: QueueCategory[] = ["match", "hold", "processing", "verify", "ready", "overdue"];

export function parseQueueCategory(value: unknown): QueueCategory {
  if (typeof value === "string" && categories.includes(value as QueueCategory)) return value as QueueCategory;
  throw new Error("Invalid queue category.");
}

export function parseQueueLimit(value: unknown) {
  const n = Number(value ?? 20);
  if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error("Queue page size must be between 1 and 50.");
  return n;
}

function decodeCursor(value: unknown, category: QueueCategory, centreId: string) {
  if (!value) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), "base64url").toString("utf8")) as { category?: string; centreId?: string; offset?: number };
    if (parsed.category !== category || parsed.centreId !== centreId || !Number.isInteger(parsed.offset) || parsed.offset! < 0) throw new Error();
    return parsed.offset!;
  } catch {
    throw new Error("Invalid queue cursor.");
  }
}

function cursor(category: QueueCategory, centreId: string, offset: number) {
  return Buffer.from(JSON.stringify({ category, centreId, offset })).toString("base64url");
}

function categoryOf(parcel: Parcel, now: number): QueueCategory | null {
  if (!parcel.studentId && parcel.status !== "collected") return "match";
  if (parcel.status === "on_hold") return "hold";
  if (parcel.status === "received" && !!parcel.studentId) return "processing";
  if (parcel.status === "processing") return "verify";
  if (parcel.status === "ready" && parcel.readyAt && now - Date.parse(parcel.readyAt) > 7 * 86400000) return "overdue";
  if (parcel.status === "ready") return "ready";
  return null;
}

function action(category: QueueCategory) {
  return { match: "Match", hold: "Review", processing: "Process", verify: "Verify", ready: "View", overdue: "Remind" }[category];
}

export function queueFor(data: DemoData, centreId: string, now = Date.now()) {
  const parcels = data.parcels.filter((parcel) => parcel.collectionCentreId === centreId);
  const location = new Map(data.locations.map((item) => [item.id, `${item.rack} · ${item.level} · ${item.slot}`]));
  const student = new Map(data.students.map((item) => [item.id, item.name]));
  const grouped = new Map<QueueCategory, QueueTask[]>(categories.map((category) => [category, []]));
  for (const parcel of parcels) {
    const category = categoryOf(parcel, now);
    if (!category) continue;
    grouped.get(category)!.push({ id: parcel.id, trackingNumber: parcel.trackingNumber, recipient: parcel.studentId ? student.get(parcel.studentId) ?? null : null, labelName: parcel.labelName, status: parcel.status, category, location: parcel.storageLocationId ? location.get(parcel.storageLocationId) ?? null : null, receivedAt: parcel.receivedAt, readyAt: parcel.readyAt ?? null, updatedAt: parcel.updatedAt, action: action(category) });
  }
  for (const items of grouped.values()) items.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
  return { parcels, grouped };
}

export function queueSummary(data: DemoData, centreId: string, now = Date.now()) {
  const queue = queueFor(data, centreId, now);
  const count = (category: QueueCategory) => queue.grouped.get(category)!.length;
  const ready = queue.parcels.filter((parcel) => parcel.status === "ready").length;
  return { counts: { matching: count("match"), hold: count("hold"), processing: count("processing"), verify: count("verify"), ready, overdue: count("overdue"), attention: count("match") + count("hold") + count("processing") + count("verify") + count("overdue"), active: queue.parcels.filter((parcel) => !["collected", "returned"].includes(parcel.status)).length }, centreId };
}

export function queuePage(data: DemoData, centreId: string, category: QueueCategory, limit: number, rawCursor?: unknown) {
  const queue = queueFor(data, centreId);
  const items = queue.grouped.get(category)!;
  const offset = decodeCursor(rawCursor, category, centreId);
  const page = items.slice(offset, offset + limit);
  return { items: page, nextCursor: offset + page.length < items.length ? cursor(category, centreId, offset + page.length) : null, category };
}
