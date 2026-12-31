import { BrandMark } from "@/components/ui/brand-mark";
import { organization } from "@/lib/organization";
import { cn } from "@/lib/cn";

/** Mail2Go wordmark — an independent parcel service identity. */
export function Logo({ className, inverted }: { className?: string; inverted?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", className)}>
      {!organization().logoUrl && <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
        <rect width="32" height="32" rx="9" fill={inverted ? "#fff" : "var(--brand)"} />
        <path
          d="M9 11.5 16 8l7 3.5v9L16 24l-7-3.5v-9Z"
          fill="none"
          stroke={inverted ? "var(--brand)" : "#fff"}
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path d="M9 11.5 16 15l7-3.5M16 15v9" fill="none" stroke={inverted ? "var(--brand)" : "#fff"} strokeWidth="1.8" strokeLinejoin="round" />
        <circle cx="24" cy="8" r="3" fill="var(--accent)" />
      </svg>}
      <span className={cn("text-[19px]", inverted ? "text-white" : "text-brand")}>
        <BrandMark inverted={inverted} />
      </span>
    </span>
  );
}
