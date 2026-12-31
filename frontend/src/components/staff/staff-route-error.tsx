"use client";

import { RouteError } from "@/components/route-error";
import { useT } from "@/components/staff/staff-language";

/** Staff error boundary: nothing was saved by the failed screen, so staff can safely retry. */
export function StaffRouteError({ error, retry, home }: { error: unknown; retry: () => void; home: string }) {
  const { t } = useT();
  return <RouteError error={error} retry={retry} homeHref={home} labels={{ title: t("This screen couldn't load"), body: t("Nothing was changed. Try again, or go back to the work queue. If it keeps happening, tell your supervisor."), retry: t("Try again"), home: t("Back to work queue"), reference: t("Reference") }} />;
}
