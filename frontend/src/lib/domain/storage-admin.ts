import { z } from "zod";
import type { DemoData, ID, Result, StorageLocation } from "../types";
import { STORAGE_KINDS } from "../types";
import { recordAudit, type EngineContext } from "./engine";
import { availabilityOf, occupancyByLocation, storageCode, storageDescription, storageKind } from "./shelf";

/**
 * Storage configuration for one collection centre (individual slots and shared
 * shelves). The caller checks the `admin.storage.manage` permission for the
 * centre; these functions enforce the data rules and audit every change.
 */

export const MAX_SHARED_CAPACITY = 200;

const pad = (n: number) => String(n).padStart(2, "0");

export const createStorageSchema = z
  .object({
    centreId: z.string().min(1),
    kind: z.enum(STORAGE_KINDS),
    rack: z.string().trim().regex(/^[A-Za-z0-9]{1,4}$/, "Use a short rack name (letters or digits, up to 4)."),
    level: z.number().int().min(1, "Level must be 1 or more.").max(20),
    slot: z.number().int().min(1).max(99).optional(),
    size: z.enum(["S", "M", "L"]),
    capacity: z.number().int("Capacity must be a whole number.").min(1, "Capacity must be at least 1.").max(MAX_SHARED_CAPACITY, `Capacity can be at most ${MAX_SHARED_CAPACITY}.`).optional(),
    label: z.string().trim().max(40).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "individual_slot" && v.slot === undefined) ctx.addIssue({ code: "custom", message: "Choose a slot number." });
    if (v.kind === "shared_shelf" && v.capacity === undefined) ctx.addIssue({ code: "custom", message: "Enter how many parcels the shelf holds." });
  });

export const updateStorageSchema = z.object({
  label: z.string().trim().max(40).nullable().optional(),
  capacity: z.number().int("Capacity must be a whole number.").min(1, "Capacity must be at least 1.").max(MAX_SHARED_CAPACITY).optional(),
  disabled: z.boolean().optional(),
});

const fail = (code: "VALIDATION" | "NOT_FOUND" | "LOCATION_UNAVAILABLE" | "FORBIDDEN", message: string) => ({ ok: false as const, error: { code, message } });

export function createStorageLocation(input: DemoData, raw: unknown, ctx: EngineContext): Result<{ data: DemoData; location: StorageLocation }> {
  const parsed = createStorageSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Check the storage details.");
  const v = parsed.data;
  if (!input.centres.some((c) => c.id === v.centreId)) return fail("NOT_FOUND", "Collection centre not found.");
  const rack = v.rack.toUpperCase();
  const shared = v.kind === "shared_shelf";
  const id = shared ? `${v.centreId}:${rack}-${pad(v.level)}-shared` : `${v.centreId}:${rack}-${pad(v.level)}-${pad(v.slot!)}`;
  if (input.locations.some((l) => l.id === id)) return fail("VALIDATION", shared ? `Rack ${rack} level ${v.level} already has a shared shelf.` : `Slot ${rack}-${pad(v.level)}-${pad(v.slot!)} already exists.`);
  const location: StorageLocation = {
    id,
    collectionCentreId: v.centreId,
    rack,
    level: v.level,
    slot: shared ? 0 : v.slot!,
    size: v.size,
    parcelId: null,
    kind: v.kind,
    ...(shared ? { capacity: v.capacity } : {}),
    ...(v.label ? { label: v.label } : {}),
  };
  const data = structuredClone(input);
  data.locations.push(location);
  recordAudit(data, ctx, "storage.created", `${shared ? `Shared shelf ${storageCode(location)} (capacity ${v.capacity})` : `Individual slot ${storageCode(location)}`} created at ${v.centreId}`);
  return { ok: true, value: { data, location } };
}

export function updateStorageLocation(input: DemoData, id: ID, raw: unknown, ctx: EngineContext): Result<{ data: DemoData; location: StorageLocation }> {
  const parsed = updateStorageSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Check the storage details.");
  const v = parsed.data;
  const current = input.locations.find((l) => l.id === id);
  if (!current) return fail("NOT_FOUND", "Storage location not found.");
  const shared = storageKind(current) === "shared_shelf";
  const used = availabilityOf(current, occupancyByLocation(input.parcels)).used;
  if (v.capacity !== undefined) {
    if (!shared) return fail("VALIDATION", "Individual slots always hold one parcel. Create a shared shelf for more.");
    if (v.capacity < used) return fail("LOCATION_UNAVAILABLE", `${storageCode(current)} holds ${used} parcels now; capacity can't go below that.`);
  }
  const data = structuredClone(input);
  const loc = data.locations.find((l) => l.id === id)!;
  const changes: string[] = [];
  if (v.capacity !== undefined && v.capacity !== current.capacity) {
    changes.push(`capacity ${current.capacity} → ${v.capacity}`);
    loc.capacity = v.capacity;
  }
  if (v.disabled !== undefined && v.disabled !== !!current.disabled) {
    changes.push(v.disabled ? "disabled for new parcels" : "re-enabled");
    if (v.disabled) loc.disabled = true;
    else delete loc.disabled;
  }
  if (v.label !== undefined && (v.label || undefined) !== current.label) {
    changes.push(`label "${current.label ?? ""}" → "${v.label ?? ""}"`);
    if (v.label) loc.label = v.label;
    else delete loc.label;
  }
  if (!changes.length) return { ok: true, value: { data: input, location: current } };
  recordAudit(data, ctx, "storage.updated", `${storageDescription(current)}: ${changes.join("; ")}`);
  return { ok: true, value: { data, location: loc } };
}

/** Inventory for one or more centres with live occupancy and the active parcels in each place. */
export function storageInventory(data: DemoData, centres: readonly ID[]) {
  const occupancy = occupancyByLocation(data.parcels);
  const parcelsAt = new Map<string, { id: ID; trackingNumber: string; status: string }[]>();
  for (const p of data.parcels) {
    if (!p.storageLocationId || p.status === "collected" || p.status === "returned" || !centres.includes(p.collectionCentreId)) continue;
    const list = parcelsAt.get(p.storageLocationId) ?? [];
    list.push({ id: p.id, trackingNumber: p.trackingNumber, status: p.status });
    parcelsAt.set(p.storageLocationId, list);
  }
  return data.locations
    .filter((l) => centres.includes(l.collectionCentreId))
    .map((l) => ({ ...l, kind: storageKind(l), code: storageCode(l), description: storageDescription(l), availability: availabilityOf(l, occupancy), parcels: parcelsAt.get(l.id) ?? [] }))
    .sort((a, b) => a.collectionCentreId.localeCompare(b.collectionCentreId) || a.rack.localeCompare(b.rack) || a.level - b.level || a.slot - b.slot);
}

export const STORAGE_PAGE_MAX = 100;

export interface StorageQuery {
  rack?: string;
  kind?: "individual_slot" | "shared_shelf";
  /** Matches the code, label or a tracking number stored there (case-insensitive). */
  search?: string;
  status?: "available" | "full" | "disabled";
  page?: number;
  pageSize?: number;
}

/**
 * Bounded, centre-scoped inventory page with per-rack summaries (computed over
 * the whole scope, before paging, so the rack overview is always complete).
 */
export function pageStorageInventory(data: DemoData, centres: readonly ID[], q: StorageQuery) {
  const all = storageInventory(data, centres);
  const racks = new Map<string, { rack: string; locations: number; used: number; capacity: number; sharedShelves: number }>();
  for (const l of all) {
    const r = racks.get(l.rack) ?? { rack: l.rack, locations: 0, used: 0, capacity: 0, sharedShelves: 0 };
    r.locations++;
    r.used += l.availability.used;
    r.capacity += l.availability.capacity;
    if (l.kind === "shared_shelf") r.sharedShelves++;
    racks.set(l.rack, r);
  }
  const term = q.search?.trim().toLowerCase() ?? "";
  const rows = all.filter(
    (l) =>
      (!q.rack || l.rack === q.rack) &&
      (!q.kind || l.kind === q.kind) &&
      (!q.status || (q.status === "disabled" ? !!l.disabled : q.status === "full" ? !l.disabled && l.availability.full : !l.disabled && !l.availability.full)) &&
      (!term || l.code.toLowerCase().includes(term) || (l.label ?? "").toLowerCase().includes(term) || l.parcels.some((p) => p.trackingNumber.toLowerCase().includes(term))),
  );
  const pageSize = Math.min(Math.max(1, Math.floor(q.pageSize ?? 25)), STORAGE_PAGE_MAX);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(Math.max(1, Math.floor(q.page ?? 1)), pageCount);
  const totals = rows.reduce((t, l) => ({ used: t.used + l.availability.used, capacity: t.capacity + l.availability.capacity }), { used: 0, capacity: 0 });
  return {
    items: rows.slice((page - 1) * pageSize, page * pageSize),
    total: rows.length,
    page,
    pageSize,
    pageCount,
    totals,
    racks: [...racks.values()].sort((a, b) => a.rack.localeCompare(b.rack, undefined, { numeric: true })),
  };
}
