import { cn } from "@/lib/cn";

/** A placeholder block shaped like the content it stands in for. Hidden from assistive technology. */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cn("block rounded-md bg-ink/[0.07] motion-safe:animate-pulse", className)} />;
}

/** List-row placeholders matching the grouped parcel rows (title line plus a meta line). */
export function SkeletonRows({ rows = 4, label = "Loading…" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="divide-y divide-line overflow-hidden rounded-xl bg-surface">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-[60px] items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-56 max-w-full" /></div>
          <Skeleton className="h-6 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}
