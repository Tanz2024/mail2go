import * as engine from "@/lib/domain/engine";
import { recommendShelves } from "@/lib/domain/shelf";
import { importParcels, planImport } from "@/lib/domain/import";
import { DEMO_STUDENT_ID } from "@/lib/demo/seed";
import { useDemoStore, type DemoState } from "@/lib/demo/store";
import type { Result } from "@/lib/types";
import type { UniMailServices } from "./types";

/** Mock services backed by the central Zustand demo store. */
const state = () => useDemoStore.getState();
const data = () => state().data;
function voidResult(r: Result<unknown>): Result {
  return r.ok ? { ok: true, value: undefined } : r;
}

export function createMockServices(): UniMailServices {
  const exec: DemoState["run"] = (op) => useDemoStore.getState().run(op);

  return {
    parcels: {
      list: async () => data().parcels,
      getById: async (id) => data().parcels.find((p) => p.id === id) ?? null,
      findByTracking: async (t) => engine.findByTracking(data(), t) ?? null,
      register: async (input) => exec((d, ctx) => engine.registerParcel(d, input, ctx)),
      startProcessing: async (id) => voidResult(exec((d, ctx) => engine.startProcessing(d, id, ctx))),
      markReady: async (id, c) => exec((d, ctx) => engine.markReady(d, id, c, ctx)),
      placeOnHold: async (id, reason, note) => voidResult(exec((d, ctx) => engine.placeOnHold(d, id, reason, note, ctx))),
      releaseHold: async (id) => voidResult(exec((d, ctx) => engine.releaseHold(d, id, ctx))),
      assignRecipient: async (id, sid) => voidResult(exec((d, ctx) => engine.assignRecipient(d, id, sid, ctx))),
      previewImport: async (csv) => planImport(data(), csv),
      importCsv: async (csv) =>
        exec((d, ctx) => importParcels(d, csv, d.staff.find((s) => s.id === ctx.actorId)?.collectionCentreId ?? d.centres[0].id, ctx)),
      recordShelfSearch: async (id, input) => exec((d, ctx) => engine.recordShelfSearch(d, id, input.found, input.searchedLocationId, input.note, ctx)),
    },
    students: {
      list: async () => data().students,
      getById: async (id) => data().students.find((s) => s.id === id) ?? null,
      search: async (q, limit = 6) => searchStudents(data().students, q, limit),
    },
    storage: {
      listLocations: async (centreId) => data().locations.filter((l) => l.collectionCentreId === centreId),
      assign: async (parcelId, locationId) => voidResult(exec((d, ctx) => engine.assignStorage(d, parcelId, locationId, ctx))),
      recommend: async (parcelId) => {
        const d = data();
        const p = d.parcels.find((x) => x.id === parcelId);
        if (!p) return [];
        return recommendShelves({
          centreId: p.collectionCentreId,
          parcelSize: p.size,
          locations: d.locations,
          studentLocationIds: d.parcels
            .filter((o) => o.studentId && o.studentId === p.studentId && o.id !== p.id && o.storageLocationId)
            .map((o) => o.storageLocationId!),
        });
      },
    },
    notifications: {
      listForStudent: async (sid) => data().notifications.filter((n) => n.studentId === sid),
      markAllRead: async (sid) => useDemoStore.getState().replaceData(engine.markNotificationsRead(data(), sid)),
      sendReminder: async (id) => voidResult(exec((d, ctx) => engine.sendReminder(d, id, ctx))),
    },
    pickup: {
      credentialForParcel: async (parcelId) =>
        data().credentials.find((c) => c.parcelId === parcelId && !c.revokedAt) ?? null,
      verify: async (code) => engine.verifyPickup(data(), code),
      confirmHandover: async (input) => exec((d, ctx) => engine.confirmHandover(d, input, ctx)),
      refresh: async (parcelId) => exec((d, ctx) => engine.refreshCredential(d, parcelId, d.parcels.find((p) => p.id === parcelId)?.studentId ?? "", ctx)),
    },
    proxy: {
      listForStudent: async () => data().proxyRequests.filter((r) => r.studentId === (state().viewer?.subjectId ?? DEMO_STUDENT_ID)),
      // The request belongs to the parcel's student (the demo's engine actor is the staff persona).
      request: async (input) => exec((d, ctx) => engine.createProxyRequest(d, input.parcelId, d.parcels.find((p) => p.id === input.parcelId)?.studentId ?? "", input.proxyName, input.identityDetails, input.expiresAt, ctx)),
      listForStaff: async () => data().proxyRequests,
      review: async (id, input) => exec((d, ctx) => engine.reviewProxyRequest(d, id, input.status, input.reason, ctx)),
      cancel: async (id) => exec((d, ctx) => engine.cancelProxyRequest(d, id, d.proxyRequests.find((r) => r.id === id)?.studentId ?? "", ctx)),
    },
  };
}

export function searchStudents<T extends { name: string; preferredName: string; studentNumber: string; email: string }>(
  students: T[],
  query: string,
  limit = 6,
): T[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return students
    .map((s) => {
      const name = s.name.toLowerCase();
      let score = 0;
      if (s.studentNumber.startsWith(q)) score = 4;
      else if (name.startsWith(q) || s.preferredName.toLowerCase().startsWith(q)) score = 3;
      else if (name.split(/\s+/).some((w) => w.startsWith(q))) score = 2;
      else if (name.includes(q) || s.email.toLowerCase().includes(q)) score = 1;
      return { s, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name))
    .slice(0, limit)
    .map((x) => x.s);
}
