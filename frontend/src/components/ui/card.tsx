import type { HTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  // Operational surfaces should read as work areas, not marketing cards.
  // Keep the border for grouping and scanning, but remove the decorative
  // floating-card treatment that makes staff screens feel like a template.
  return <div className={cn("overflow-hidden rounded-xl bg-surface", className)} {...props} />;
}

export function SectionTitle({ title, action, id }: { title: string; action?: React.ReactNode; id?: string }) {
  return (
    <div className="mb-3 flex items-end justify-between gap-3">
      <h2 id={id} className="text-[20px] font-bold tracking-[-0.01em] text-ink">
        {title}
      </h2>
      {action}
    </div>
  );
}
