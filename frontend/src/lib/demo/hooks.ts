"use client";

import { useMemo } from "react";
import type { ID, Parcel, ParcelStatus } from "@/lib/types";
import { useDemoStore } from "./store";
import { DEMO_STUDENT_ID } from "./seed";

/**
 * Read hooks. Components use these instead of reaching into the store shape,
 * so a future Appwrite implementation (realtime subscriptions + cache) can
 * provide the same hooks.
 */

export const useData = () => useDemoStore((s) => s.data);
export const useHydrated = () => useDemoStore((s) => s.hydrated);

/** Signed-in student when backed by the API, otherwise the demo persona. */
export const useCurrentStudentId = () => useDemoStore((s) => (s.viewer?.role === "student" ? s.viewer.subjectId : DEMO_STUDENT_ID));
export const useViewer = () => useDemoStore((s) => s.viewer);

export function useCurrentStudent() {
  const data = useData();
  const id = useCurrentStudentId();
  return data.students.find((s) => s.id === id)!;
}

const STATUS_PRIORITY: Record<ParcelStatus, number> = { ready: 0, on_hold: 1, processing: 2, received: 3, collected: 4, returned: 5 };

export function sortForStudent(parcels: Parcel[]): Parcel[] {
  return [...parcels].sort(
    (a, b) => STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status] || b.updatedAt.localeCompare(a.updatedAt),
  );
}

export function useStudentParcels(explicitId?: ID) {
  const data = useData();
  const current = useCurrentStudentId();
  const studentId = explicitId ?? current;
  return useMemo(() => sortForStudent(data.parcels.filter((p) => p.studentId === studentId)), [data, studentId]);
}

export function useStudentNotifications(explicitId?: ID) {
  const data = useData();
  const current = useCurrentStudentId();
  const studentId = explicitId ?? current;
  return useMemo(() => data.notifications.filter((n) => n.studentId === studentId), [data, studentId]);
}

export function useParcel(id: ID) {
  const data = useData();
  return useMemo(() => {
    const parcel = data.parcels.find((p) => p.id === id) ?? null;
    if (!parcel) return null;
    return {
      parcel,
      student: data.students.find((s) => s.id === parcel.studentId) ?? null,
      centre: data.centres.find((c) => c.id === parcel.collectionCentreId)!,
      location: data.locations.find((l) => l.id === parcel.storageLocationId) ?? null,
      credential:
        data.credentials.find((c) => c.parcelId === parcel.id && !c.revokedAt && !c.redeemedAt) ??
        data.credentials.find((c) => c.parcelId === parcel.id && c.redeemedAt) ??
        null,
      history: data.audit.filter((a) => a.parcelId === parcel.id),
    };
  }, [data, id]);
}

export function useCentre(id: ID) {
  const data = useData();
  return data.centres.find((c) => c.id === id);
}
