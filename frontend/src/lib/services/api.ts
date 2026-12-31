import { useDemoStore } from "@/lib/demo/store";
import type { Notification, PickupCredential, Result, StorageLocation, Student } from "@/lib/types";
import { mutate, requestJson, type Scoped } from "./api-client";
import { createMockServices } from "./mock";
import { markFresh } from "./live-sync";
import type { UniMailServices } from "./types";

/** Commits the server's authoritative snapshot so every read hook re-renders. */
export function applyScoped(scoped: Scoped) {
  useDemoStore.getState().setRemote(scoped.snapshot, scoped.viewer);
}

async function call<T>(path: string, body?: unknown): Promise<Result<T>> {
  const res = await mutate<T>(path, body);
  if (res.scoped) markFresh(res.scoped);
  return res.ok ? { ok: true, value: res.value } : { ok: false, error: res.error };
}

const voidCall = async (path: string, body?: unknown): Promise<Result> => {
  const r = await call<unknown>(path, body);
  return r.ok ? { ok: true, value: undefined } : r;
};

/**
 * API services. Reads come from the role-scoped server snapshot held in the
 * store (same shape as the demo); every mutation is executed by the server.
 */
export function createApiServices(): UniMailServices {
  const local = createMockServices();
  const p = (id: string, action: string) => `/staff/parcels/${encodeURIComponent(id)}/${action}`;

  return {
    parcels: {
      ...local.parcels,
      register: (input) => call("/staff/parcels", input),
      startProcessing: (id) => voidCall(p(id, "processing")),
      markReady: (id, confirmations) => call(p(id, "ready"), confirmations),
      placeOnHold: (id, reason, note) => voidCall(p(id, "hold"), { reason, note }),
      releaseHold: (id) => voidCall(p(id, "release")),
      assignRecipient: (id, studentId, reason, evidence) => voidCall(p(id, "recipient"), { studentId, ...(reason ? { reason } : {}), ...(evidence ? { recipientEvidence: evidence } : {}) }),
      previewImport: (csv) => call("/staff/parcels/import/preview", { csv }),
      importCsv: (csv) => call("/staff/parcels/import", { csv }),
      recordShelfSearch: (id, input) => call(`/staff/parcels/${encodeURIComponent(id)}/shelf-search`, input),
    },
    students: {
      list: async () => requestJson<Student[]>("/staff/students"),
      getById: async (id) => (await requestJson<Student[]>(`/staff/students?q=${encodeURIComponent(id)}`)).find((s) => s.id === id) ?? null,
      search: async (query, limit = 50) => (await requestJson<Student[]>(`/staff/students?q=${encodeURIComponent(query)}`)).slice(0, limit),
    },
    storage: {
      listLocations: async (centreId) => requestJson<StorageLocation[]>(`/staff/storage/locations?centreId=${encodeURIComponent(centreId)}`),
      assign: (parcelId, locationId) => voidCall(p(parcelId, "storage"), { locationId }),
      recommend: async () => [],
    },
    notifications: {
      listForStudent: async (studentId) => {
        const rows = await requestJson<Notification[]>("/student/notifications");
        return rows.filter((item) => item.studentId === studentId);
      },
      markAllRead: async () => {
        await call("/student/notifications/read");
      },
      sendReminder: (id) => voidCall(p(id, "reminder")),
    },
    pickup: {
      credentialForParcel: async (parcelId) => {
        try { const r = await requestJson<{ credential?: PickupCredential }>(`/student/parcels/${encodeURIComponent(parcelId)}/credential`, { method: "POST", body: JSON.stringify({}) }); return r.credential ?? null; } catch { return null; }
      },
      verify: (code) => call("/staff/pickup/verify", { code }),
      confirmHandover: (input) => call("/staff/pickup/confirm", input),
      refresh: async (parcelId) => {
        try { const response = await requestJson<{ credential: PickupCredential }>(`/student/parcels/${encodeURIComponent(parcelId)}/credential`, { method: "POST", body: JSON.stringify({}) }); return { ok: true, value: { credential: response.credential } }; }
        catch (error) { return { ok: false, error: error instanceof Error ? { code: "NETWORK" as const, message: error.message } : { code: "NETWORK" as const, message: "Pickup credential request failed." } }; }
      },
    },
    proxy: {
      listForStudent: async () => {
        const res = await fetch("/api/student/proxy-requests", { credentials: "include" });
        return res.ok ? res.json() : [];
      },
      request: (input) => call("/student/proxy-requests", input),
      listForStaff: async () => {
        const res = await fetch("/api/staff/proxy-requests", { credentials: "include" });
        return res.ok ? res.json() : [];
      },
      review: (id, input) => call(`/staff/proxy-requests/${encodeURIComponent(id)}/review`, input),
      cancel: (id) => call(`/student/proxy-requests/${encodeURIComponent(id)}/cancel`),
    },
  };
}
