"use client";

import { usePathname } from "next/navigation";

/** Signed-in app screens get the iOS-style theme (system font); sign-in screens keep their own look. */
export function AppTheme({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  if (/\/(login|onboarding)(\/|$)/.test(pathname)) return <>{children}</>;
  return <div className="app-theme min-h-dvh bg-bg text-ink">{children}</div>;
}
