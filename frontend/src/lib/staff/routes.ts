"use client";

import { usePathname } from "next/navigation";

/**
 * The staff screens are shared by the live app (/staff, API-backed) and the
 * local demo (/demo/staff). Every link must stay inside the current one, or a
 * signed-in officer would silently drop into demo data.
 */
export function useStaffHref() {
  const base = usePathname().startsWith("/demo") ? "/demo/staff" : "/staff";
  return (path = "") => `${base}${path}`;
}

export const parcelHref = (href: (p?: string) => string, id: string) => href(`/parcels?id=${encodeURIComponent(id)}`);
