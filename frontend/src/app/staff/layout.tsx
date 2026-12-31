import { terms } from "@/lib/organization";
import type { Metadata, Viewport } from "next";
import { StaffGate } from "@/components/staff/staff-gate";
import { QuickTour } from "@/components/onboarding/quick-tour";

/** The staff area is installable as its own home-screen app (scoped to /staff). */
export const metadata: Metadata = {
  title: { default: terms("UniMail Staff"), template: terms("%s · UniMail Staff") },
  robots: { index: false, follow: false },
  manifest: "/staff.webmanifest",
  appleWebApp: { capable: true, title: terms("UniMail Staff"), statusBarStyle: "default" },
  icons: { apple: "/staff-icon/180" },
};

/** Lets the bottom tab bar sit above the iPhone home indicator. */
export const viewport: Viewport = { viewportFit: "cover", themeColor: "#ffffff" };

export default function StaffLayout({ children }: { children: React.ReactNode }) {
  return <StaffGate><QuickTour role="staff" />{children}</StaffGate>;
}
