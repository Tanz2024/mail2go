"use client";

import { useEffect, useState } from "react";
import { fetchAdminAccess, type AdminAccess } from "./api-client";
import { getServiceMode } from "./mode";

/**
 * The signed-in staff member's explicit admin permissions (API mode only).
 * `null` while loading or in the local demo; the server re-checks everything.
 */
export function useAdminAccess(): { access: AdminAccess | null; loading: boolean; error: string | null } {
  const [state, setState] = useState<{ access: AdminAccess | null; loading: boolean; error: string | null }>(() => ({ access: null, loading: getServiceMode() === "api", error: null }));
  useEffect(() => {
    if (getServiceMode() !== "api") return;
    let live = true;
    void fetchAdminAccess().then((r) => {
      if (live) setState(r.ok ? { access: r.value, loading: false, error: null } : { access: null, loading: false, error: r.error.message });
    });
    return () => {
      live = false;
    };
  }, []);
  return state;
}

export const hasPermission = (access: AdminAccess | null, permission: keyof AdminAccess["permissions"]) => !!access?.permissions[permission]?.length;
