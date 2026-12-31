import { terms } from "../organization";
import type { Parcel, ParcelSize, StorageKind, StorageLocation } from "../types";
import { formatLocation, shortLocation } from "./format";

// ---------------------------------------------------------------------------
// Storage occupancy (single source of truth for every view and the engine)
// ---------------------------------------------------------------------------

/** Parcels that still physically occupy storage. Holds keep their place; collected/returned don't. */
export const occupiesStorage = (p: Pick<Parcel, "status" | "storageLocationId">) => !!p.storageLocationId && p.status !== "collected" && p.status !== "returned";

export const storageKind = (l: Pick<StorageLocation, "kind">): StorageKind => l.kind ?? "individual_slot";

/** Active parcels a location may hold: 1 for an individual slot, the configured count for a shared shelf. */
export const capacityOf = (l: Pick<StorageLocation, "kind" | "capacity">) => (storageKind(l) === "shared_shelf" ? Math.max(1, l.capacity ?? 1) : 1);

/**
 * Active allocations per location, derived from the parcels themselves (their
 * `storageLocationId`), so occupancy can never drift from the parcel records.
 */
export function occupancyByLocation(parcels: readonly Pick<Parcel, "status" | "storageLocationId">[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of parcels) if (occupiesStorage(p)) out.set(p.storageLocationId!, (out.get(p.storageLocationId!) ?? 0) + 1);
  return out;
}

export interface StorageAvailability {
  used: number;
  capacity: number;
  remaining: number;
  full: boolean;
  acceptsNew: boolean;
}

export function availabilityOf(l: StorageLocation, occupancy: Map<string, number>): StorageAvailability {
  const capacity = capacityOf(l);
  const used = storageKind(l) === "shared_shelf" ? (occupancy.get(l.id) ?? 0) : Math.max(occupancy.get(l.id) ?? 0, l.parcelId ? 1 : 0);
  const remaining = Math.max(0, capacity - used);
  return { used, capacity, remaining, full: remaining === 0, acceptsNew: remaining > 0 && !l.disabled };
}

/** Short staff-facing code: "A-02-01" for a slot, "B-02" (or its label) for a shared shelf. */
export const storageCode = (l: StorageLocation) => shortLocation(l);

/** Plain-language description: "Rack A · Level 02 · Slot 01" or "Rack B · Level 02 · Shared shelf". */
export const storageDescription = (l: StorageLocation) => formatLocation(l);

/**
 * Smart Shelf Recommendation — a transparent, deterministic rule set.
 * This is NOT artificial intelligence. Every suggestion comes with the rules
 * that produced it so staff can trust or override it.
 *
 * Rules (in priority order):
 *  1. Only free slots in the parcel's collection centre.
 *  2. The slot's capacity class must fit the parcel (S ≤ M ≤ L).
 *  3. Prefer an exact size match — don't waste large slots on small parcels.
 *  4. Prefer the same rack as the student's other waiting parcels, so all of
 *     them are retrieved in one trip to the shelf.
 *  5. Prefer waist-height levels (fast, ergonomic retrieval).
 *  6. Tie-break by rack, level, slot order (stable and predictable).
 */

const SIZE_RANK: Record<ParcelSize, number> = { S: 1, M: 2, L: 3 };

export interface ShelfRecommendationInput {
  centreId: string;
  parcelSize: ParcelSize;
  locations: StorageLocation[];
  /** Locations already holding this student's active parcels. */
  studentLocationIds?: string[];
  /** Active allocations per location (from occupancyByLocation). Omitted = slots judged by `parcelId` only. */
  occupancy?: Map<string, number>;
  /** Where the parcel being placed is now (it doesn't count against itself). */
  currentLocationId?: string | null;
}

export interface ShelfRecommendation {
  location: StorageLocation;
  score: number;
  reasons: string[];
}

export function fits(location: StorageLocation, size: ParcelSize): boolean {
  return SIZE_RANK[location.size] >= SIZE_RANK[size];
}

export function scoreLocation(
  location: StorageLocation,
  input: ShelfRecommendationInput,
  studentRacks: Set<string>,
): ShelfRecommendation {
  const reasons: string[] = [];
  let score = 0;

  const waste = SIZE_RANK[location.size] - SIZE_RANK[input.parcelSize];
  if (waste === 0) {
    score += 40;
    reasons.push("Exact size match for this parcel");
  } else {
    score += 40 - waste * 15;
    reasons.push(`Fits, but slot is larger than needed`);
  }

  if (studentRacks.has(location.rack)) {
    score += 30;
    reasons.push(terms(`Same rack as this student's other waiting parcel`));
  }

  if (location.level === 2 || location.level === 3) {
    score += 15;
    reasons.push("Waist-height level for quick retrieval");
  }

  if (storageKind(location) === "shared_shelf") {
    const a = availabilityOf(location, input.occupancy ?? new Map());
    // Fuller shared shelves first keeps whole shelves free for later bulk arrivals.
    score += Math.round((a.used / a.capacity) * 10);
    reasons.push(`Shared shelf: ${a.used} of ${a.capacity} used`);
  }

  return { location, score, reasons };
}

export function recommendShelves(input: ShelfRecommendationInput, limit = 3): ShelfRecommendation[] {
  const studentRacks = new Set(
    input.locations.filter((l) => input.studentLocationIds?.includes(l.id)).map((l) => l.rack),
  );

  const occupancy = new Map(input.occupancy ?? []);
  // A parcel being moved doesn't count against its own current place.
  if (input.currentLocationId) occupancy.set(input.currentLocationId, Math.max(0, (occupancy.get(input.currentLocationId) ?? 1) - 1));
  const free = (l: StorageLocation) => {
    if (l.disabled) return false;
    if (storageKind(l) === "individual_slot") {
      const own = l.id === input.currentLocationId;
      return (l.parcelId === null || own) && (occupancy.get(l.id) ?? 0) === 0;
    }
    return availabilityOf(l, occupancy).remaining > 0;
  };
  return input.locations
    .filter((l) => l.collectionCentreId === input.centreId && free(l) && fits(l, input.parcelSize))
    .map((l) => scoreLocation(l, input, studentRacks))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.location.rack.localeCompare(b.location.rack) ||
        a.location.level - b.location.level ||
        a.location.slot - b.location.slot,
    )
    .slice(0, limit)
    .map((r) => ({ ...r, reasons: [storageKind(r.location) === "shared_shelf" ? "Shared shelf has space" : "Slot is free", ...r.reasons] }));
}

export function describeRecommendation(r: ShelfRecommendation): string {
  return `${formatLocation(r.location)} — ${r.reasons.join("; ")}`;
}
