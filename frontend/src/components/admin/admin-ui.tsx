"use client";

import { organization, terms } from "@/lib/organization";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { adminRequest, type AdminAccess } from "@/lib/services/api-client";
import { hasPermission, useAdminAccess } from "@/lib/services/use-admin-access";
import type { Permission } from "@/lib/domain/permissions";
import { Alert } from "@/components/ui/alert";
import { cn } from "@/lib/cn";

/**
 * Administration area (English only for now). Each section is shown only when
 * the account holds the matching explicit permission; the server enforces the
 * same checks and scopes on every request.
 */

const SECTIONS: { href: string; label: string; permission: Permission }[] = [
  { href: "/staff/admin", label: "Operations", permission: "analytics.view" },
  { href: "/staff/admin/unclaimed", label: "Unclaimed & returns", permission: "unclaimed.manage" },
  { href: "/staff/admin/policies", label: "Centre policies", permission: "admin.policy.edit" },
  { href: "/staff/admin/storage", label: "Storage", permission: "admin.storage.manage" },
  { href: "/staff/admin/audit", label: "Audit", permission: "audit.view" },
  { href: "/staff/admin/retention", label: "Retention", permission: "retention.view" },
  { href: "/staff/admin/monitoring", label: "Monitoring", permission: "monitoring.view" },
  { href: "/staff/admin/identity", label: "Identity & access", permission: "admin.identity.manage" },
  { href: "/staff/admin/access", label: "Staff requests", permission: "admin.staff.manage" },
  { href: "/staff/admin/recovery", label: "Account recovery", permission: "admin.staff.manage" },
];

export function visibleAdminSections(access: AdminAccess | null) {
  return SECTIONS.filter((s) => hasPermission(access, s.permission) && !access?.unavailable?.includes(s.permission));
}

export function AdminFrame({ title, description, permission, children }: { title: string; description: string; permission: Permission; children: (access: AdminAccess) => ReactNode }) {
  const { access, loading, error } = useAdminAccess();
  const pathname = usePathname();
  const sections = visibleAdminSections(access);
  return (
    <div>
      <header className="mb-4">
        <h1 className="text-[30px] font-bold leading-tight tracking-[-0.025em]">{title}</h1>
        <p className="mt-0.5 text-[15px] text-muted">{description}</p>
      </header>
      {sections.length > 0 && (
        <nav aria-label="Administration sections" className="-mx-4 mb-5 overflow-x-auto px-4">
          <ul className="flex gap-1.5 whitespace-nowrap">
            {sections.map((s) => (
              <li key={s.href}>
                <Link href={s.href} aria-current={pathname === s.href ? "page" : undefined} className={cn("inline-flex min-h-11 items-center rounded-full border px-3.5 text-sm font-medium", pathname === s.href ? "border-brand-2 bg-brand-2/[0.08] text-brand-2" : "border-line text-muted hover:text-ink")}>
                  {s.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {access?.dataClassification === "synthetic" && (
        <p className="mb-4 inline-flex rounded-full border border-accent/50 bg-accent/15 px-2.5 py-1 text-xs font-semibold text-warning">{terms("Synthetic demonstration data — not real university records")}</p>
      )}
      {loading ? (
        <Loading label="Checking your permissions…" />
      ) : error ? (
        <Alert tone="danger" live title="Couldn't load your permissions.">{error}</Alert>
      ) : !access || !hasPermission(access, permission) ? (
        <Alert tone="warning" title="You don't have access to this section.">{terms("Administrative access is granted explicitly per person and scope. Ask your university administrator.")}</Alert>
      ) : access.unavailable?.includes(permission) ? (
        <Alert tone="info" title="Not available on this deployment yet.">This section is not served by the current server, so nothing here would be accurate. Use the other sections above; this one will appear once it is supported.</Alert>
      ) : (
        children(access)
      )}
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="flex min-h-24 items-center justify-center gap-2 text-sm text-muted">
      <span className="size-4 rounded-full border-2 border-line border-t-brand-2 motion-safe:animate-spin" aria-hidden /> {label}
    </div>
  );
}

/** Loads an admin endpoint; `reload` re-fetches after a change. */
export function useAdmin<T>(path: string | null) {
  const [state, setState] = useState<{ data: T | null; error: string | null; key: string | null }>({ data: null, error: null, key: null });
  const [tick, setTick] = useState(0);
  const key = path ? `${path}#${tick}` : null;
  useEffect(() => {
    if (!path) return;
    let live = true;
    void adminRequest<T>(path).then((r) => {
      if (live) setState(r.ok ? { data: r.value, error: null, key: `${path}#${tick}` } : { data: null, error: r.error.message, key: `${path}#${tick}` });
    });
    return () => {
      live = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data: state.data, error: state.error, loading: !!key && state.key !== key, reload };
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-xl bg-surface p-4">
      <p className="text-[13px] text-muted">{label}</p>
      <p className="mt-1 text-[26px] font-semibold tabular-nums tracking-tight text-ink">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
    </div>
  );
}

/** Accessible table: caption, column headers, horizontal scroll on small screens. */
export function DataTable({ caption, columns, rows, empty = "Nothing to show." }: { caption: string; columns: string[]; rows: ReactNode[][]; empty?: string }) {
  return (
    // Focusable so keyboard users can scroll wide tables. On phones each row stacks into a labelled card row.
    <div role="region" aria-label={caption} tabIndex={0} className="overflow-x-auto rounded-xl bg-surface focus-visible:outline-2 focus-visible:outline-brand-2">
      <table className="w-full text-left text-sm max-sm:block sm:min-w-[560px]">
        <caption className="px-4 pt-3 text-left text-sm font-semibold text-ink max-sm:block max-sm:pb-2">{caption}</caption>
        <thead className="max-sm:hidden">
          <tr className="border-b border-line text-[13px] text-muted">
            {columns.map((c) => (
              <th key={c} scope="col" className="px-4 py-2.5 font-semibold">{c || <span className="sr-only">Actions</span>}</th>
            ))}
          </tr>
        </thead>
        <tbody className="max-sm:block">
          {rows.length === 0 ? (
            <tr className="max-sm:block"><td colSpan={columns.length} className="px-4 py-6 text-center text-muted max-sm:block">{empty}</td></tr>
          ) : (
            rows.map((r, i) => (
              <tr key={i} className="border-b border-line last:border-0 max-sm:block max-sm:px-4 max-sm:py-3">
                {r.map((cell, j) => (
                  <td key={j} data-label={columns[j]} className="px-4 py-2.5 align-top max-sm:flex max-sm:justify-between max-sm:gap-3 max-sm:px-0 max-sm:py-0.5 max-sm:text-right max-sm:before:shrink-0 max-sm:before:text-left max-sm:before:text-muted max-sm:before:content-[attr(data-label)] max-sm:first:text-left max-sm:first:font-semibold max-sm:first:before:hidden">{cell}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function ActionError({ message }: { message: string | null }) {
  return message ? <Alert tone="danger" live>{message}</Alert> : null;
}

export const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-MY", { timeZone: organization().timeZone, dateStyle: "medium", timeStyle: "short" }) : "—");
export const fmtMinutes = (m: number | null) => (m === null ? "—" : m < 120 ? `${Math.round(m)} min` : m < 2880 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} d`);

// ------------------------------------------------------------------ trend chart

export interface TrendPoint { bucket: string; received: number; collected: number }

const SERIES = [
  { key: "received", label: "Received", varName: "--series-1" },
  { key: "collected", label: "Collected", varName: "--series-2" },
] as const;

/**
 * Two-series grouped bar chart (received vs collected per period). Legend +
 * direct totals, hover/focus tooltip, and a table view for screen readers.
 */
export function TrendChart({ points }: { points: TrendPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const max = Math.max(1, ...points.flatMap((p) => [p.received, p.collected]));
  const W = 640;
  const H = 200;
  const pad = { l: 32, r: 8, t: 10, b: 24 };
  const band = (W - pad.l - pad.r) / Math.max(1, points.length);
  const barW = Math.max(2, Math.min(14, band / 2 - 3));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const ticks = [0, Math.ceil(max / 2), max];
  const label = (b: string) => (b.length === 7 ? b : b.slice(5));
  return (
    <figure className="unimail-chart rounded-xl bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <figcaption className="text-sm font-semibold text-ink">Parcels received and collected</figcaption>
        <div className="flex items-center gap-3 text-xs text-muted">
          {SERIES.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: `var(${s.varName})` }} aria-hidden /> {s.label}</span>
          ))}
          <button type="button" onClick={() => setTable((v) => !v)} aria-pressed={table} className="min-h-11 rounded-md border border-line px-2.5 text-xs font-medium text-ink">{table ? "Show chart" : "Show table"}</button>
        </div>
      </div>
      {points.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">No parcels in this range.</p>
      ) : table ? (
        <div className="mt-3"><DataTable caption="Received and collected per period" columns={["Period", "Received", "Collected"]} rows={points.map((p) => [p.bucket, p.received, p.collected])} /></div>
      ) : (
        <div className="relative mt-3">
          <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Bar chart of parcels received and collected over ${points.length} periods. Use "Show table" for the values.`}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth={1} />
                <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={10} fill="var(--ink-muted)">{t}</text>
              </g>
            ))}
            {points.map((p, i) => {
              const x0 = pad.l + i * band + band / 2 - barW - 1;
              return (
                <g key={p.bucket} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                  <rect x={pad.l + i * band} y={pad.t} width={band} height={H - pad.t - pad.b} fill="transparent" />
                  {SERIES.map((s, k) => {
                    const v = p[s.key];
                    const top = y(v);
                    const h = Math.max(0, H - pad.b - top);
                    return <path key={s.key} d={h > 0 ? `M${x0 + k * (barW + 2)},${H - pad.b} v${-Math.max(0, h - 2)} q0,-2 2,-2 h${barW - 4} q2,0 2,2 v${Math.max(0, h - 2)} z` : ""} fill={`var(${s.varName})`} opacity={hover === null || hover === i ? 1 : 0.45} />;
                  })}
                  {(points.length <= 14 || i % Math.ceil(points.length / 10) === 0) && <text x={pad.l + i * band + band / 2} y={H - 8} textAnchor="middle" fontSize={10} fill="var(--ink-muted)">{label(p.bucket)}</text>}
                </g>
              );
            })}
            <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="var(--axis)" strokeWidth={1} />
          </svg>
          {hover !== null && points[hover] && (
            <div role="status" className="pointer-events-none absolute top-0 rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg" style={{ left: `min(calc(${((pad.l + hover * band + band / 2) / W) * 100}% + 8px), calc(100% - 9rem))` }}>
              <p className="font-semibold text-ink">{points[hover].bucket}</p>
              {SERIES.map((s) => (
                <p key={s.key} className="flex items-center gap-1.5 text-ink"><span className="size-2 rounded-sm" style={{ background: `var(${s.varName})` }} aria-hidden /> {s.label}: <span className="tabular-nums">{points[hover][s.key]}</span></p>
              ))}
            </div>
          )}
        </div>
      )}
      <style>{`
        .unimail-chart { --series-1: #2a78d6; --series-2: #eb6834; --grid: #ecebef; --axis: #c9c5cf; --ink-muted: #6f6a75; }
        @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .unimail-chart { --series-1: #3987e5; --series-2: #d95926; --grid: #2d2a33; --axis: #4a4652; --ink-muted: #a7a2ad; } }
        @media (forced-colors: active) { .unimail-chart path { fill: CanvasText; } }
      `}</style>
    </figure>
  );
}
