"use client";

import { ArchiveIcon, ArrowUUpLeftIcon, CheckCircleIcon, ClockIcon, PackageIcon, PauseCircleIcon } from "@phosphor-icons/react";
import type { ParcelStatus } from "@/lib/types";
import { cn } from "@/lib/cn";
import { useT } from "@/components/staff/staff-language";
import { tk } from "@/lib/staff/i18n";

const META: Record<ParcelStatus, { label: string; className: string; icon: typeof ClockIcon }> = {
  received: { label: tk("Received"), className: "bg-info-bg text-brand", icon: PackageIcon },
  processing: { label: tk("Processing"), className: "bg-warning-bg text-brand", icon: ClockIcon },
  on_hold: { label: tk("On hold"), className: "bg-danger-bg text-brand", icon: PauseCircleIcon },
  ready: { label: tk("Ready"), className: "bg-success-bg text-brand", icon: CheckCircleIcon },
  collected: { label: tk("Collected"), className: "bg-ink/5 text-muted", icon: ArchiveIcon },
  returned: { label: tk("Returned to sender"), className: "bg-ink/5 text-muted", icon: ArrowUUpLeftIcon },
};

export function StatusBadge({ status, className, long }: { status: ParcelStatus; className?: string; long?: boolean }) {
  const m = META[status];
  const Icon = m.icon;
  const { t } = useT();
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold",
        m.className,
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {t(long && status === "ready" ? "Ready for collection" : m.label)}
    </span>
  );
}

export function statusTone(status: ParcelStatus) {
  return META[status].className;
}
