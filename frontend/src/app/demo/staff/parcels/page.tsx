"use client";

import { SkeletonRows } from "@/components/ui/skeleton";
import { ArrowLeftIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { tk } from "@/lib/staff/i18n";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { Parcel } from "@/lib/types";
import { shortLocation } from "@/lib/domain/format";
import { useData } from "@/lib/demo/hooks";
import { PageHeader } from "@/components/staff/staff-nav";
import { ParcelManager } from "@/components/staff/parcel-manager";
import { StatusBadge } from "@/components/parcel/status-badge";
import { EmptyState } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { cn } from "@/lib/cn";
import { useStaffHref } from "@/lib/staff/routes";
import { useT } from "@/components/staff/staff-language";
import { getServiceMode } from "@/lib/services/mode";
import { searchStaffParcels, type StaffParcelSearchRow } from "@/lib/services/api-client";

const FILTERS: { key: string; label: string; match: (p: Parcel) => boolean }[] = [
  { key: "active", label: tk("Active"), match: (p) => p.status !== "collected" },
  { key: "received", label: tk("Received"), match: (p) => p.status === "received" },
  { key: "processing", label: tk("Processing"), match: (p) => p.status === "processing" },
  { key: "ready", label: tk("Ready"), match: (p) => p.status === "ready" },
  { key: "exceptions", label: tk("Exceptions"), match: (p) => p.status === "on_hold" || (!p.studentId && p.status !== "collected") },
  { key: "collected", label: tk("Collected"), match: (p) => p.status === "collected" },
];

function StaffParcels() {
  const data = useData();
  const params = useSearchParams();
  const router = useRouter();
  const href = useStaffHref();
  const { t, ago } = useT();
  const selectedId = params.get("id");
  const filter = FILTERS.find((f) => f.key === params.get("filter")) ?? FILTERS[0];
  const [q, setQ] = useState("");
  const [remoteRows, setRemoteRows] = useState<StaffParcelSearchRow[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const remoteSearch = getServiceMode() === "api" && q.trim().length > 0;

  useEffect(() => {
    if (!remoteSearch) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setRemoteLoading(true);
      searchStaffParcels(q.trim(), filter.key === "active" ? undefined : filter.key, 25)
        .then((result) => { if (!cancelled) { setRemoteRows(result); setRemoteError(null); } })
        .catch((error: unknown) => { if (!cancelled) setRemoteError(error instanceof Error ? error.message : t("Could not search parcels")); })
        .finally(() => { if (!cancelled) setRemoteLoading(false); });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [filter.key, q, remoteSearch, t]);

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (v) next.set(k, v);
    else next.delete(k);
    router.replace(`${href("/parcels")}${next.size ? `?${next}` : ""}`, { scroll: false });
    if (k === "id") window.scrollTo({ top: 0 });
  };

  const rows = useMemo(() => {
    const query = q.trim().toLowerCase();
    return data.parcels
      .filter(filter.match)
      .filter((p) => {
        if (!query) return true;
        const s = data.students.find((x) => x.id === p.studentId);
        return [p.trackingNumber, p.labelName, s?.name, s?.studentNumber].some((v) => v?.toLowerCase().includes(query));
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [data, filter, q]);

  const studentName = (p: Parcel) => data.students.find((s) => s.id === p.studentId)?.name;
  const loc = (p: Parcel) => {
    const l = data.locations.find((x) => x.id === p.storageLocationId);
    return l ? shortLocation(l) : "—";
  };

  return (
    <>
      <div className={cn(selectedId && "sr-only xl:not-sr-only")}><PageHeader title={t("Parcels")} /></div>
      <div className={cn("grid gap-5", selectedId && "xl:grid-cols-[1fr_440px]")}>
        <div className={cn("min-w-0 space-y-4", selectedId && "hidden xl:block")}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <Input aria-label={t("Search parcels")} type="search" enterKeyHint="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Tracking, name or student ID")} className="h-12 pl-9" />
            </div>
          </div>
          {/* Phones: one compact control that still shows every count. */}
          <div className="flex items-center gap-3 sm:hidden">
            <label htmlFor="parcel-filter" className="shrink-0 text-sm font-medium">{t("Show")}</label>
            <Select id="parcel-filter" value={filter.key} onChange={(e) => setParam("filter", e.target.value === "active" ? null : e.target.value)} className="h-11 flex-1">
              {FILTERS.map((f) => <option key={f.key} value={f.key}>{t(f.label)} ({data.parcels.filter(f.match).length})</option>)}
            </Select>
          </div>
          <div role="tablist" aria-label={t("Status filter")} className="hidden flex-wrap gap-1.5 sm:flex">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                role="tab"
                aria-selected={f.key === filter.key}
                onClick={() => setParam("filter", f.key === "active" ? null : f.key)}
                className={cn(
                  "flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium",
                  f.key === filter.key ? "bg-ink text-surface" : "bg-surface text-muted ring-1 ring-line hover:text-ink",
                )}
              >
                {t(f.label)}
                <span className={cn("text-xs", f.key === filter.key ? "text-white/80" : "text-meta")}>{data.parcels.filter(f.match).length}</span>
              </button>
            ))}
          </div>

          {remoteSearch ? (
            remoteLoading ? <SkeletonRows rows={4} label={t("Searching…")} /> : remoteError ? <EmptyState icon={MagnifyingGlassIcon} title={remoteError} /> : remoteRows.length === 0 ? <EmptyState icon={MagnifyingGlassIcon} title={t("No parcels match")} /> : (
              <ul className="divide-y divide-line overflow-hidden rounded-xl bg-surface">
                {remoteRows.map((p) => <li key={p.id}><button type="button" aria-label={t("Open parcel {code}", { code: p.trackingNumber })} onClick={() => setParam("id", p.id)} className="flex min-h-20 w-full items-center gap-3 px-4 py-3 text-left hover:bg-bg">
                  <span className="min-w-0 flex-1"><span className="block truncate font-mono text-[15px] font-semibold">{p.trackingNumber}</span><span className="block truncate text-[13px] text-muted">{p.recipient ?? <span className="text-brand">{t("Unmatched")} · {p.labelName}</span>}</span></span>
                  <span className="flex shrink-0 flex-col items-end gap-1"><StatusBadge status={p.status as Parcel["status"]} /><span className="font-mono text-[13px] text-muted">{p.location ?? "—"}</span></span>
                </button></li>)}
              </ul>
            )
          ) : rows.length === 0 ? (
            <EmptyState icon={MagnifyingGlassIcon} title={t("No parcels match")} />
          ) : (
            <>
              {/* Desktop table */}
              <Card className="hidden overflow-hidden md:block">
                <table className="w-full text-sm">
                  <thead className="bg-bg text-left text-xs uppercase tracking-wide text-muted">
                    <tr>
                      <th scope="col" className="px-4 py-3 font-medium">{t("Tracking")}</th>
                      <th scope="col" className="px-4 py-3 font-medium">{t("Recipient")}</th>
                      <th scope="col" className="px-4 py-3 font-medium">{t("Status")}</th>
                      <th scope="col" className="px-4 py-3 font-medium">{t("Shelf")}</th>
                      <th scope="col" className={cn("px-4 py-3 font-medium", selectedId && "hidden 2xl:table-cell")}>{t("Updated")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {rows.map((p) => (
                      <tr
                        key={p.id}
                        className={cn("cursor-pointer hover:bg-bg", p.id === selectedId && "bg-brand/[0.04]")}
                        onClick={() => setParam("id", p.id)}
                      >
                        <td className="px-4 py-3">
                          <button className="font-mono font-semibold text-ink hover:text-brand-2" onClick={(e) => { e.stopPropagation(); setParam("id", p.id); }}>
                            {p.trackingNumber}
                          </button>
                          <div className="text-xs text-muted">{p.courier}</div>
                        </td>
                        <td className="px-4 py-3">{studentName(p) ?? <span className="font-medium text-brand">{t("Unmatched")}</span>}</td>
                        <td className="px-4 py-3"><StatusBadge status={p.status} /></td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono">{loc(p)}</td>
                        <td className={cn("whitespace-nowrap px-4 py-3 text-muted", selectedId && "hidden 2xl:table-cell")}>{ago(p.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
              {/* Phone list */}
              <ul className="divide-y divide-line overflow-hidden rounded-xl bg-surface md:hidden">
                {rows.map((p) => (
                  <li key={p.id}>
                    <button type="button" aria-label={t("Open parcel {code}", { code: p.trackingNumber })} onClick={() => setParam("id", p.id)} className={cn("flex min-h-[68px] w-full items-center gap-3 px-4 py-2.5 text-left active:bg-bg", p.id === selectedId && "bg-brand-2/[0.04]")}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-[15px] font-semibold">{p.trackingNumber}</span>
                        <span className="block truncate text-[13px] text-muted">{studentName(p) ?? <span className="text-brand">{t("Unmatched")} · {p.labelName}</span>}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        <StatusBadge status={p.status} />
                        {loc(p) !== "—" ? <span className="rounded-md bg-brand-2/10 px-1.5 py-0.5 font-mono text-[12px] font-semibold text-brand-2">{loc(p)}</span> : <span className="text-[12px] text-muted">{t("No shelf")}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        {selectedId && (
          // Phones: the detail is the whole screen, so no card frame; from tablet up it sits in a panel.
          <div className="h-fit sm:rounded-lg sm:border sm:border-line sm:bg-surface sm:p-5 sm:shadow-card xl:sticky xl:top-20">
            <button onClick={() => setParam("id", null)} className="-ml-1 mb-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
              <ArrowLeftIcon className="size-4" aria-hidden /> {t("All parcels")}
            </button>
            <ParcelManager key={selectedId} parcelId={selectedId} />
          </div>
        )}
      </div>
    </>
  );
}

export default function Page() {
  return (
    <Suspense>
      <StaffParcels />
    </Suspense>
  );
}
