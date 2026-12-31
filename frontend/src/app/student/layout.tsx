import { terms } from "@/lib/organization";
import type { Metadata } from "next";
import { QuickTour } from "@/components/onboarding/quick-tour";

export const metadata: Metadata = { title: terms("Student area"), robots: { index: false, follow: false } };
export default function StudentLayout({ children }: { children: React.ReactNode }) { return <><QuickTour role="student" />{children}</>; }
