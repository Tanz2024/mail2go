"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { DemoData, ID, Result, Role } from "@/lib/types";
import * as engine from "@/lib/domain/engine";
import { createSeedData, DEMO_DATA_VERSION, DEMO_STAFF_ID } from "./seed";
import { getServiceMode } from "@/lib/services/mode";
import type { Viewer } from "@/lib/services/api-client";

/**
 * The ONE place UniMail touches browser storage.
 *
 * Demo-only: localStorage is per-browser, unencrypted and editable by the user.
 * It is never used for real personal data and is not synchronised between devices.
 */
export const STORAGE_KEY = "unimail-demo-v1";

type Ctx = engine.EngineContext;

export interface DemoState {
  data: DemoData;
  role: Role;
  hydrated: boolean;
  setRole: (role: Role) => void;
  reset: () => void;
  /** Applies an engine operation and commits its new dataset on success. */
  run: <T extends { data: DemoData }>(op: (data: DemoData, ctx: Ctx) => Result<T>) => Result<Omit<T, "data">>;
  replaceData: (data: DemoData) => void;
  /** Signed-in user when backed by the API; null in the local demo. */
  viewer: Viewer | null;
  /** Commits a server snapshot (API mode). */
  setRemote: (data: DemoData, viewer: Viewer) => void;
  /** Drops server data so it never leaks into the local demo. */
  clearRemote: () => void;
}

let contextFactory: () => Ctx = () => engine.defaultContext(DEMO_STAFF_ID);

/** Test hook: deterministic ids, codes and clock. */
export function setEngineContextFactory(f: () => Ctx) {
  contextFactory = f;
}

export const useDemoStore = create<DemoState>()(
  persist(
    (set, get) => ({
      data: createSeedData(),
      role: "student",
      hydrated: false,
      setRole: (role) => set({ role }),
      reset: () => set({ data: createSeedData() }),
      replaceData: (data) => set({ data }),
      viewer: null,
      setRemote: (data, viewer) => set({ data, viewer }),
      clearRemote: () => set({ data: createSeedData(), viewer: null }),
      run: (op) => {
        const res = op(get().data, contextFactory());
        if (!res.ok) return res;
        const { data, ...rest } = res.value;
        set({ data });
        return { ok: true, value: rest };
      },
    }),
    {
      name: STORAGE_KEY,
      version: DEMO_DATA_VERSION,
      // Server data (API mode) is never written to the demo's localStorage.
      storage: createJSONStorage(() => ({
        getItem: (k) => window.localStorage.getItem(k),
        setItem: (k, v) => {
          if (getServiceMode() === "mock") window.localStorage.setItem(k, v);
        },
        removeItem: (k) => window.localStorage.removeItem(k),
      })),
      skipHydration: true,
      partialize: (s) => ({ data: s.data, role: s.role }),
      // Any schema change discards old demo data instead of attempting a risky migration.
      migrate: () => ({ data: createSeedData(), role: "student" as Role }),
      merge: (persisted, current) => {
        const p = persisted as Partial<DemoState> | undefined;
        if (!p?.data || p.data.version !== DEMO_DATA_VERSION) return current;
        return { ...current, data: p.data, role: p.role ?? current.role };
      },
      onRehydrateStorage: () => () => {
        useDemoStore.setState({ hydrated: true });
      },
    },
  ),
);

export async function hydrateDemoStore() {
  await useDemoStore.persist.rehydrate();
  useDemoStore.setState({ hydrated: true });
}

export const currentStaffId = (): ID => DEMO_STAFF_ID;
