"use client";

import { useEffect } from "react";
import { WarningCircleIcon } from "@phosphor-icons/react";

/**
 * Shared recovery screen for route error boundaries. It never shows raw error details (server errors only
 * carry a digest) and offers the two safe recoveries: try again, or go back to the section's home.
 */
export function RouteError({ error, retry, homeHref, labels }: {
  error: unknown;
  retry: () => void;
  homeHref: string;
  labels: { title: string; body: string; retry: string; home: string; reference: string };
}) {
  const digest = error instanceof Error && "digest" in error ? String((error as Error & { digest?: string }).digest ?? "") : "";
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div role="alert" className="mx-auto max-w-md py-12 text-center">
      <WarningCircleIcon className="mx-auto size-10 text-warning" aria-hidden />
      <h1 className="mt-3 text-[22px] font-semibold tracking-tight text-ink">{labels.title}</h1>
      <p className="mt-2 text-[15px] leading-6 text-muted">{labels.body}</p>
      {digest && <p className="mt-2 font-mono text-xs text-muted">{labels.reference}: {digest}</p>}
      <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
        <button type="button" onClick={() => { window.location.reload(); retry(); }} className="min-h-12 rounded-xl bg-brand-2 px-5 text-[15px] font-semibold text-white motion-safe:active:scale-[0.98]">{labels.retry}</button>
        <a href={homeHref} className="grid min-h-12 place-items-center rounded-xl border border-line bg-surface px-5 text-[15px] font-semibold text-ink">{labels.home}</a>
      </div>
    </div>
  );
}
