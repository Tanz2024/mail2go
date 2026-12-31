import { QuickTour } from "@/components/onboarding/quick-tour";

export default function StudentLayout({ children }: { children: React.ReactNode }) {
  return <><QuickTour role="student" />{children}</>;
}
