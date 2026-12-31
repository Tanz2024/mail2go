import { terms } from "../organization";
import type { ParcelSize, ParcelStatus, StorageLocation } from "../types";

const pad = (n: number) => String(n).padStart(2, "0");

type LocationLike = Pick<StorageLocation, "rack" | "level" | "slot"> & Partial<Pick<StorageLocation, "kind" | "label">>;

export function formatLocation(loc: LocationLike): string {
  if (loc.kind === "shared_shelf") return `Rack ${loc.rack} · Level ${pad(loc.level)} · Shared shelf`;
  return `Rack ${loc.rack} · Level ${pad(loc.level)} · Slot ${pad(loc.slot)}`;
}

export function shortLocation(loc: LocationLike): string {
  if (loc.kind === "shared_shelf") return loc.label?.trim() || `${loc.rack}-${pad(loc.level)}`;
  return `${loc.rack}-${pad(loc.level)}-${pad(loc.slot)}`;
}

export const STATUS_LABEL: Record<ParcelStatus, string> = {
  received: "Received",
  processing: "Processing",
  on_hold: "On hold",
  ready: "Ready for collection",
  collected: "Collected",
  returned: "Returned to sender",
};

/** Student-facing guidance — the core "don't make a wasted trip" message. */
export const STUDENT_NEXT_STEP: Record<ParcelStatus, string> = {
  received: "Arrived at the centre. Please don't visit yet — we'll email you when it's ready.",
  processing: "Processing — please don't visit yet. We'll email you when it's ready.",
  on_hold: "On hold. The parcel centre will contact you — please don't visit yet.",
  ready: terms("Ready for collection. Show your pickup QR and student ID at the counter."),
  collected: "Collected. Nothing else to do.",
  returned: "Returned to the sender after the holding period. Contact the parcel centre if you have questions.",
};

export const SIZE_LABEL: Record<ParcelSize, string> = { S: "Small", M: "Medium", L: "Large" };

export function normaliseTracking(input: string): string {
  return input.replace(/[\s-]+/g, "").toUpperCase();
}

export function normaliseCode(input: string): string {
  const raw = input.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  // Accept with or without dashes: UMK7QF3XPA -> UM-K7QF-3XPA
  if (/^UM[A-Z0-9]{8}$/.test(raw)) return `UM-${raw.slice(2, 6)}-${raw.slice(6)}`;
  return input.trim().toUpperCase();
}
