"use client";

import { StaffRouteError } from "@/components/staff/staff-route-error";

export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  return <StaffRouteError error={error} retry={retry} home="/demo/staff" />;
}
