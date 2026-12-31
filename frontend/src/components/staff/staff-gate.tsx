"use client";

import { usePathname } from "next/navigation";
import { ApiProvider } from "@/components/auth/api-provider";
import { StaffShell } from "@/components/staff/staff-nav";
import { StaffLanguageProvider } from "@/components/staff/staff-language";

/** Live staff area: sign-in, password reset and centre choice stand alone; everything else needs a staff session at a centre. */
export function StaffGate({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (path === "/staff/login" || path === "/staff/forgot-password" || path === "/staff/centre") return <>{children}</>;
  return (
    <ApiProvider role="staff">
      <StaffLanguageProvider><StaffShell>{children}</StaffShell></StaffLanguageProvider>
    </ApiProvider>
  );
}
