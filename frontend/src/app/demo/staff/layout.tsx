import type { Viewport } from "next";
import { StaffShell } from "@/components/staff/staff-nav";
import { StaffLanguageProvider } from "@/components/staff/staff-language";
import { QuickTour } from "@/components/onboarding/quick-tour";

export const viewport: Viewport = { viewportFit: "cover" };

export default function DemoStaffLayout({ children }: { children: React.ReactNode }) {
  return <StaffLanguageProvider><QuickTour role="staff" /><StaffShell>{children}</StaffShell></StaffLanguageProvider>;
}
