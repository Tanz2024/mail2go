"use client";

import { CheckCircleIcon, EnvelopeSimpleIcon, XCircleIcon, XIcon } from "@phosphor-icons/react";
import { create } from "zustand";
import { cn } from "@/lib/cn";

type Toast = { id: number; tone: "success" | "error" | "email"; title: string; body?: string };

const useToasts = create<{ toasts: Toast[]; push: (t: Omit<Toast, "id">) => void; dismiss: (id: number) => void }>((set) => ({
  toasts: [],
  push: (t) => {
    const id = Date.now() + Math.random();
    set((s) => ({ toasts: [...s.toasts.slice(-2), { ...t, id }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })), 6000);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
}));

export const toast = (t: Omit<Toast, "id">) => useToasts.getState().push(t);

const ICON = { success: CheckCircleIcon, error: XCircleIcon, email: EnvelopeSimpleIcon };

export function Toaster() {
  const { toasts, dismiss } = useToasts();
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 top-14 z-50 flex flex-col items-center gap-2 px-4 sm:items-end sm:pr-6">
      {toasts.map((t) => {
        const Icon = ICON[t.tone];
        return (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            className="animate-rise pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-2xl border border-line bg-surface p-3.5 shadow-lg"
          >
            <Icon
              className={cn(
                "mt-0.5 size-5 shrink-0",
                t.tone === "success" && "text-brand",
                t.tone === "error" && "text-brand",
                t.tone === "email" && "text-brand-2",
              )}
              aria-hidden
            />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-semibold text-ink">{t.title}</p>
              {t.body && <p className="mt-0.5 text-muted">{t.body}</p>}
            </div>
            <button onClick={() => dismiss(t.id)} className="rounded-md p-1 text-muted hover:bg-bg" aria-label="Dismiss">
              <XIcon className="size-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
