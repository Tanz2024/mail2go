"use client";

import { terms } from "@/lib/organization";
import { CheckCircleIcon, ClockIcon, PackageIcon, QrCodeIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { cn } from "@/lib/cn";

const STEPS = [
  { key: "arrived", label: "Arrived", icon: PackageIcon, title: "Arrived at the centre", body: "Not ready yet. No need to visit.", tone: "bg-info-bg text-brand" },
  { key: "processing", label: "Processing", icon: ClockIcon, title: "We're getting your parcel ready.", body: "We'll email you when it's ready. No need to visit yet.", tone: "bg-warning-bg text-brand" },
  { key: "ready", label: "Ready", icon: CheckCircleIcon, title: "Your parcel is ready!", body: "Verified on Rack B · Level 04 by staff.", tone: "bg-success-bg text-brand" },
] as const;

/** Interactive phone preview on the landing page. Purely illustrative. */
export function StatusPreview() {
  const [i, setI] = useState(1);
  const s = STEPS[i];
  const ready = s.key === "ready";
  return (
    <div className="mx-auto w-full max-w-[340px]">
      <div className="rounded-[2.4rem] border border-line bg-surface p-3 shadow-2xl shadow-brand/10">
        <div className="rounded-[1.9rem] bg-bg p-5">
          <p className="text-xs text-muted">{terms("9:41 · Mail2Go")}</p>
          <p className="mt-4 text-lg font-semibold">Welcome back, Aina!</p>
          <p className="text-sm text-muted">Your parcels, made simple.</p>
          <div
            key={s.key}
            className={cn("animate-rise mt-4 rounded-2xl p-4", ready ? "bg-success text-white" : "border border-line bg-surface")}
            aria-live="polite"
          >
            <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold", ready ? "bg-white/20" : s.tone)}>
              <s.icon className="size-3" aria-hidden /> {s.label}
            </span>
            <p className="mt-3 text-lg font-semibold leading-snug">{s.title}</p>
            <p className={cn("mt-1 text-sm", ready ? "text-white/85" : "text-muted")}>{s.body}</p>
            <p className={cn("mt-3 font-mono text-xs", ready ? "text-white/80" : "text-muted")}>MY123456789 · Main centre</p>
            <div
              className={cn(
                "mt-4 flex h-11 items-center justify-center gap-2 rounded-xl text-sm font-semibold",
                ready ? "bg-white text-brand" : "bg-bg text-muted/70",
              )}
            >
              <QrCodeIcon className="size-4" aria-hidden /> {ready ? "Show Pickup QR" : "QR unlocks when ready"}
            </div>
          </div>
        </div>
      </div>
      <div role="group" aria-label="Preview parcel status" className="mt-5 flex justify-center gap-1 rounded-full border border-line bg-surface p-1">
        {STEPS.map((st, idx) => (
          <button
            key={st.key}
            onClick={() => setI(idx)}
            aria-pressed={idx === i}
            className={cn("flex-1 rounded-full px-3 py-2 text-sm font-medium transition-colors", idx === i ? "bg-brand text-white" : "text-muted hover:text-ink")}
          >
            {st.label}
          </button>
        ))}
      </div>
    </div>
  );
}
