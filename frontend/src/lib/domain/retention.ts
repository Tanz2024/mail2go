import type { DemoData, ID } from "../types";

/**
 * Retention management: configuration, impact preview and legal holds.
 *
 * UniMail ships with NO retention periods: an unconfigured category is kept
 * indefinitely. Even when a period and an approval reference are configured,
 * this release only *reports* what would be eligible — irreversible deletion is
 * not implemented, and security audit records are never deletable here.
 */

export const RETENTION_CATEGORIES = ["operational_audit", "security_audit", "collections", "notifications", "email_outbox", "returns"] as const;
export type RetentionCategory = (typeof RETENTION_CATEGORIES)[number];

/** Purge is intentionally unavailable until an institution-approved execution path exists. */
export const PURGE_ENABLED = false as const;
export const PURGE_DISABLED_REASON = "Deletion is disabled: no institution-approved retention schedule and execution procedure has been recorded for this deployment.";

export interface RetentionPolicy {
  category: RetentionCategory;
  /** null = not configured (keep indefinitely). */
  retentionDays: number | null;
  /** Reference to the institutional decision that set this period. */
  approvalReference: string | null;
  updatedBy: ID;
  updatedAt: string;
}

export interface LegalHold {
  id: ID;
  scopeType: "parcel" | "student" | "centre";
  scopeId: ID;
  reason: string;
  createdBy: ID;
  createdAt: string;
  releasedBy?: ID | null;
  releasedAt?: string | null;
}

export interface RetentionItem {
  id: ID;
  at: string;
  parcelId?: ID | null;
  studentId?: ID | null;
  centreId?: ID | null;
}

export interface RetentionPreviewRow {
  category: RetentionCategory;
  status: "not_configured" | "configured_pending_approval" | "approved_preview_only" | "never_deletable";
  retentionDays: number | null;
  total: number;
  pastPeriod: number;
  protectedByHold: number;
  eligible: number;
  oldest: string | null;
}

export function validateRetentionInput(input: { category: unknown; retentionDays: unknown; approvalReference?: unknown }): string | null {
  if (!(RETENTION_CATEGORIES as readonly unknown[]).includes(input.category)) return "Unknown retention category.";
  if (input.category === "security_audit" && input.retentionDays !== null) return "Security audit records can't be given a deletion period in this release.";
  if (input.retentionDays !== null && (typeof input.retentionDays !== "number" || !Number.isInteger(input.retentionDays) || input.retentionDays < 30 || input.retentionDays > 3650)) return "Retention must be a whole number of days between 30 and 3650, or not configured.";
  const ref = input.approvalReference;
  if (ref !== null && ref !== undefined && (typeof ref !== "string" || ref.trim().length < 3 || ref.length > 200)) return "Approval references must be 3–200 characters.";
  return null;
}

export const activeHolds = (holds: readonly LegalHold[]) => holds.filter((h) => !h.releasedAt);

export function heldBy(holds: readonly LegalHold[], item: RetentionItem): boolean {
  return activeHolds(holds).some((h) => (h.scopeType === "parcel" && h.scopeId === item.parcelId) || (h.scopeType === "student" && h.scopeId === item.studentId) || (h.scopeType === "centre" && h.scopeId === item.centreId));
}

/** Items per category, scoped to the permitted centres. */
export function retentionItems(data: DemoData, centres: readonly ID[], extra: Partial<Record<RetentionCategory, RetentionItem[]>> = {}): Record<RetentionCategory, RetentionItem[]> {
  const centreOf = new Map(data.parcels.map((p) => [p.id, p.collectionCentreId]));
  const studentOf = new Map(data.parcels.map((p) => [p.id, p.studentId]));
  const inScope = (parcelId?: ID | null) => !!parcelId && centres.includes(centreOf.get(parcelId) ?? "");
  return {
    operational_audit: data.audit.filter((a) => inScope(a.parcelId)).map((a) => ({ id: a.id, at: a.at, parcelId: a.parcelId, studentId: studentOf.get(a.parcelId!) ?? null, centreId: centreOf.get(a.parcelId!) })),
    collections: data.collections.filter((c) => inScope(c.parcelId)).map((c) => ({ id: c.id, at: c.collectedAt, parcelId: c.parcelId, studentId: c.studentId, centreId: centreOf.get(c.parcelId) })),
    notifications: data.notifications.filter((n) => inScope(n.parcelId)).map((n) => ({ id: n.id, at: n.createdAt, parcelId: n.parcelId, studentId: n.studentId, centreId: centreOf.get(n.parcelId) })),
    returns: (data.returns ?? []).filter((r) => centres.includes(r.centreId)).map((r) => ({ id: r.id, at: r.returnedAt ?? r.cancelledAt ?? r.requestedAt, parcelId: r.parcelId, studentId: studentOf.get(r.parcelId) ?? null, centreId: r.centreId })),
    security_audit: extra.security_audit ?? [],
    email_outbox: extra.email_outbox ?? [],
  };
}

export function previewRetention(items: Record<RetentionCategory, RetentionItem[]>, policies: readonly RetentionPolicy[], holds: readonly LegalHold[], now: Date): RetentionPreviewRow[] {
  return RETENTION_CATEGORIES.map((category) => {
    const list = items[category] ?? [];
    const policy = policies.find((p) => p.category === category);
    const days = policy?.retentionDays ?? null;
    const oldest = list.reduce<string | null>((m, i) => (!m || i.at < m ? i.at : m), null);
    const base = { category, retentionDays: days, total: list.length, oldest };
    if (category === "security_audit") return { ...base, status: "never_deletable", pastPeriod: 0, protectedByHold: 0, eligible: 0 };
    if (days === null) return { ...base, status: "not_configured", pastPeriod: 0, protectedByHold: 0, eligible: 0 };
    const cutoff = now.getTime() - days * 864e5;
    const past = list.filter((i) => Date.parse(i.at) < cutoff);
    const held = past.filter((i) => heldBy(holds, i)).length;
    return { ...base, status: policy?.approvalReference ? "approved_preview_only" : "configured_pending_approval", pastPeriod: past.length, protectedByHold: held, eligible: past.length - held };
  });
}
