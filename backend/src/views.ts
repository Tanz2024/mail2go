import type { DemoData, PickupCredential } from "../../frontend/src/lib/types";
import type { Session } from "./store";

export interface Viewer {
  role: Session["role"];
  subjectId: string;
  email: string;
  name: string;
  expiresAt: string;
}

const RECENT_AUDIT = 300;

/** Staff view of proxy requests: own centre only, approval code removed. */
export function staffProxyRequests(data: DemoData, centreId: string | undefined) {
  const parcels = new Set(data.parcels.filter((p) => !centreId || p.collectionCentreId === centreId).map((p) => p.id));
  return data.proxyRequests.filter((r) => parcels.has(r.parcelId)).map(({ authorizationCode: _code, ...rest }) => (void _code, rest));
}
const RECENT_COLLECTIONS = 150;

function trimAudit(data: DemoData, allowedParcelIds?: Set<string>) {
  const open = new Set(data.parcels.filter((p) => p.status !== "collected").map((p) => p.id));
  const recent = new Set(data.audit.slice(0, RECENT_AUDIT).map((a) => a.id));
  return data.audit.filter((a) => (!a.parcelId || !allowedParcelIds || allowedParcelIds.has(a.parcelId)) && (recent.has(a.id) || (a.parcelId && open.has(a.parcelId))));
}

/** Staff never receive live pickup codes — only the student holds a redeemable code. */
export function maskCredential(c: PickupCredential): PickupCredential {
  return { ...c, code: `${c.code.slice(0, 3)}••••-${c.code.slice(-4)}` };
}

/**
 * The slice of the dataset a session may see. Students only see their own
 * records; staff see their centre's operational data without redeemable codes.
 */
export function snapshotFor(data: DemoData, session: Session): { snapshot: DemoData; viewer: Viewer } {
  if (session.role === "staff") {
    const me = data.staff.find((s) => s.id === session.subjectId);
    const centreId = me?.collectionCentreId;
    const parcels = data.parcels.filter((p) => !centreId || p.collectionCentreId === centreId);
    const parcelIds = new Set(parcels.map((p) => p.id));
    const locationIds = new Set(parcels.map((p) => p.storageLocationId).filter(Boolean));
    return {
      viewer: { role: "staff", subjectId: session.subjectId, email: session.email, name: me?.name ?? session.email, expiresAt: session.expiresAt },
      snapshot: {
        ...data,
        parcels,
        locations: data.locations.filter((l) => !centreId || l.collectionCentreId === centreId || locationIds.has(l.id)),
        credentials: data.credentials.filter((c) => parcelIds.has(c.parcelId)).map(maskCredential),
        notifications: data.notifications.filter((n) => !n.parcelId || parcelIds.has(n.parcelId)),
        staff: me ? [me, ...data.staff.filter((s) => s.id !== me.id)] : data.staff,
        // Full history stays on the server (paged via /staff/activity and /staff/collections).
        // The snapshot keeps what live screens need: every event for open parcels + the most recent ones.
        audit: trimAudit(data, parcelIds),
        collections: data.collections.filter((c) => parcelIds.has(c.parcelId)).slice(0, RECENT_COLLECTIONS),
        // This centre's requests only, and never the approval code (the collector must present it).
        proxyRequests: staffProxyRequests(data, me?.collectionCentreId),
        returns: (data.returns ?? []).filter((r) => r.centreId === me?.collectionCentreId),
        scheduledActions: undefined,
      },
    };
  }
  const id = session.subjectId;
  const me = data.students.find((s) => s.id === id);
  const parcels = data.parcels.filter((p) => p.studentId === id);
  const parcelIds = new Set(parcels.map((p) => p.id));
  const locationIds = new Set(parcels.map((p) => p.storageLocationId).filter(Boolean));
  return {
    viewer: { role: "student", subjectId: id, email: session.email, name: me?.name ?? session.email, expiresAt: session.expiresAt },
    snapshot: {
      ...data,
      students: me ? [me] : [],
      staff: [],
      parcels,
      locations: data.locations.filter((l) => locationIds.has(l.id)),
      credentials: data.credentials.filter((c) => c.studentId === id),
      notifications: data.notifications.filter((n) => n.studentId === id),
      collections: data.collections.filter((c) => c.studentId === id),
      audit: data.audit.filter((a) => a.parcelId && parcelIds.has(a.parcelId)).map((a) => ({ ...a, actorId: "" })),
      // Only this student's own permissions (with their approval codes); staff-only logs removed.
      proxyRequests: data.proxyRequests.filter((r) => r.studentId === id),
      shelfSearches: [],
      // Only the outcome of a return for the student's own parcels — no staff ids, notes or references.
      returns: (data.returns ?? []).filter((r) => parcelIds.has(r.parcelId)).map((r) => ({ id: r.id, parcelId: r.parcelId, centreId: r.centreId, status: r.status, reason: "", requestedBy: "", requestedAt: r.requestedAt, returnedAt: r.returnedAt, notes: [] })),
      scheduledActions: undefined,
      policies: (data.policies ?? []).map((v) => ({ ...v, createdBy: "", changeNote: "" })),
    },
  };
}
