"use client";

import { useEffect } from "react";
import { hydrateDemoStore, STORAGE_KEY, useDemoStore } from "@/lib/demo/store";
import { useHydrated } from "@/lib/demo/hooks";

/**
 * Loads demo data from localStorage after mount, so server HTML and the first
 * client render match (no hydration mismatch). Also syncs between tabs of the
 * SAME browser — never across devices.
 */
export function DemoProvider({ children, fallback }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  const hydrated = useHydrated();

  useEffect(() => {
    void hydrateDemoStore();
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) void useDemoStore.persist.rehydrate();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  if (!hydrated) return <>{fallback ?? <LoadingShell />}</>;
  return <>{children}</>;
}

function LoadingShell() {
  return (
    <div className="mx-auto max-w-2xl space-y-3 p-5" aria-busy="true" aria-label="Loading demo">
      <div className="h-8 w-48 animate-pulse rounded-lg bg-line" />
      <div className="h-44 animate-pulse rounded-2xl bg-line/70" />
      <div className="h-20 animate-pulse rounded-2xl bg-line/60" />
    </div>
  );
}
