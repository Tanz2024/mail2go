import { terms } from "../organization";
import type { DemoData, ID } from "../types";

/**
 * Central authorization policy for capabilities beyond everyday parcel work.
 *
 * A generic "staff" role never implies any of these: each one must be granted
 * explicitly, to one account, at one scope (a centre, a campus, or the whole
 * university), by an approved provisioning source or an authorised admin.
 */
export const PERMISSIONS = [
  "admin.identity.manage",
  "admin.policy.edit",
  "admin.storage.manage",
  "admin.staff.manage",
  "analytics.view",
  "analytics.export",
  "audit.view",
  "audit.export",
  "retention.view",
  "retention.manage",
  "legal_hold.manage",
  "monitoring.view",
  "alerts.manage",
  "unclaimed.manage",
  "return.authorize",
  "pickup.exception",
  "pickup.manual_attestation",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type ScopeType = "university" | "campus" | "centre";

export interface PermissionGrant {
  permission: Permission;
  scopeType: ScopeType;
  scopeId: ID;
  /** Revoked grants are kept for audit and never authorize anything. */
  revokedAt?: string | null;
}

export const isPermission = (value: unknown): value is Permission => typeof value === "string" && (PERMISSIONS as readonly string[]).includes(value);

/** Campus and university that a centre belongs to (unknown centres resolve to nothing). */
export function centreScope(data: Pick<DemoData, "centres" | "campuses">, centreId: ID): { campusId?: ID; universityId?: ID } | null {
  const centre = data.centres.find((c) => c.id === centreId);
  if (!centre) return null;
  const campus = data.campuses.find((c) => c.id === centre.campusId);
  return { campusId: centre.campusId, universityId: centre.universityId ?? campus?.universityId };
}

/** True when an active grant covers the permission for this centre. */
export function canAtCentre(grants: readonly PermissionGrant[], permission: Permission, data: Pick<DemoData, "centres" | "campuses">, centreId: ID): boolean {
  const scope = centreScope(data, centreId);
  if (!scope) return false;
  return grants.some((g) => {
    if (g.revokedAt || g.permission !== permission) return false;
    if (g.scopeType === "centre") return g.scopeId === centreId;
    if (g.scopeType === "campus") return !!scope.campusId && g.scopeId === scope.campusId;
    return !!scope.universityId && g.scopeId === scope.universityId;
  });
}

/** Every centre the grants cover for a permission (used to scope aggregate queries). */
export function centresFor(grants: readonly PermissionGrant[], permission: Permission, data: Pick<DemoData, "centres" | "campuses">): ID[] {
  return data.centres.filter((c) => canAtCentre(grants, permission, data, c.id)).map((c) => c.id);
}

/**
 * Resolves the centres a request may read: the requested ones intersected with
 * the permitted ones. Requesting a centre outside the grant is an explicit denial,
 * never a silent widening or narrowing.
 */
export function resolveCentreScope(
  grants: readonly PermissionGrant[],
  permission: Permission,
  data: Pick<DemoData, "centres" | "campuses">,
  requested: { centreId?: ID; campusId?: ID },
): { ok: true; centres: ID[] } | { ok: false; reason: string } {
  const allowed = centresFor(grants, permission, data);
  if (!allowed.length) return { ok: false, reason: "Your account doesn't have this permission." };
  let wanted = allowed;
  if (requested.campusId) {
    const inCampus = data.centres.filter((c) => c.campusId === requested.campusId).map((c) => c.id);
    if (!inCampus.length || inCampus.some((id) => !allowed.includes(id))) return { ok: false, reason: terms("That campus is outside your permitted scope.") };
    wanted = inCampus;
  }
  if (requested.centreId) {
    if (!allowed.includes(requested.centreId) || !wanted.includes(requested.centreId)) return { ok: false, reason: "That collection centre is outside your permitted scope." };
    wanted = [requested.centreId];
  }
  return { ok: true, centres: wanted };
}
