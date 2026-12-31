import type { ParcelStatus } from "../types";

/**
 * Allowed parcel state transitions.
 *
 *   received → processing → ready → collected
 *        ↘         ↘          ↘
 *                on_hold  ──→ processing
 *
 *   ready / on_hold → returned  (only through the authorised return-to-sender workflow)
 *
 * "ready" is never reachable without passing through "processing", and it is
 * guarded further by staff confirmations (see engine.markReady).
 */
export const TRANSITIONS: Record<ParcelStatus, readonly ParcelStatus[]> = {
  received: ["processing", "on_hold"],
  processing: ["ready", "on_hold"],
  on_hold: ["processing", "returned"],
  ready: ["collected", "on_hold", "returned"],
  collected: [],
  returned: [],
};

export function canTransition(from: ParcelStatus, to: ParcelStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Only these statuses mean the student can be told to come in. */
export function isCollectable(status: ParcelStatus): boolean {
  return status === "ready";
}

export function isActive(status: ParcelStatus): boolean {
  return status !== "collected" && status !== "returned";
}
