import { CheckCircleIcon, InfoIcon, WarningIcon, XCircleIcon } from "@phosphor-icons/react/ssr";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

type Tone = "info" | "success" | "warning" | "danger";

const tones: Record<Tone, { box: string; icon: typeof InfoIcon }> = {
  info: { box: "bg-info-bg text-brand border-brand/10", icon: InfoIcon },
  success: { box: "bg-success-bg text-brand border-success/20", icon: CheckCircleIcon },
  warning: { box: "bg-warning-bg text-brand border-warning/20", icon: WarningIcon },
  danger: { box: "bg-danger-bg text-brand border-danger/20", icon: XCircleIcon },
};

export function Alert({
  tone = "info",
  title,
  children,
  className,
  live,
}: {
  tone?: Tone;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
  live?: boolean;
}) {
  const { box, icon: Icon } = tones[tone];
  return (
    <div
      role={live ? (tone === "danger" ? "alert" : "status") : undefined}
      className={cn("flex gap-3 rounded-xl border p-3.5 text-sm", box, className)}
    >
      <Icon className="mt-0.5 size-[18px] shrink-0" aria-hidden />
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={cn(title && "mt-0.5", "text-ink/80")}>{children}</div>}
      </div>
    </div>
  );
}

export function DemoBadge({ children = "Demo", className }: { children?: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-accent/50 bg-accent/15 px-2 py-0.5 text-[12px] font-semibold uppercase tracking-wide text-warning",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function EmptyState({ icon: Icon, title, children }: { icon: typeof InfoIcon; title: string; children?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-line bg-surface px-6 py-10 text-center">
      <div className="mx-auto mb-3 grid size-12 place-items-center rounded-full bg-bg text-muted">
        <Icon className="size-6" aria-hidden />
      </div>
      <p className="font-semibold text-ink">{title}</p>
      {children && <div className="mt-1 text-sm text-muted">{children}</div>}
    </div>
  );
}
