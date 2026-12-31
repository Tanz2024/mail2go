"use client";

import { terms } from "@/lib/organization";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CaretRightIcon, MagnifyingGlassIcon, PackageIcon, QrCodeIcon, WarningIcon } from "@phosphor-icons/react";
import type { Parcel } from "@/lib/types";
import { useData } from "@/lib/demo/hooks";
import { daysSince } from "@/lib/time";
import { shortLocation } from "@/lib/domain/format";
import { parcelHref, useStaffHref } from "@/lib/staff/routes";
import { useStaffPlace } from "@/components/staff/staff-nav";
import { cn } from "@/lib/cn";
import { useT } from "@/components/staff/staff-language";
import { getServiceMode } from "@/lib/services/mode";
import { fetchQueuePage, fetchQueueSummary, type QueueCategory, type QueuePage, type QueueSummary } from "@/lib/services/queue";
import { useLiveSync } from "@/lib/services/live-sync";

const PREVIEW_LIMIT = 3;
type QueueFilter = "all" | "processing" | "ready" | "exceptions";
const CATEGORIES: QueueCategory[] = ["match", "hold", "processing", "verify", "ready", "overdue"];
interface QueueRow { id: string; trackingNumber: string; who: string; shelf: string | null; at: string }
const SECTION: Record<QueueCategory, { title: string; titleBm: string; hint: string; hintBm: string; action: string; actionBm: string; all: string }> = {
  // Exceptions lead the queue: they block parcels from moving through the service.
  match: { title: "Needs a match", titleBm: "Tidak dipadankan", hint: terms("Match the label to a student before processing"), hintBm: terms("Padankan label dengan pelajar"), action: "Match", actionBm: "Padan", all: "/parcels?filter=exceptions" },
  hold: { title: "On hold", titleBm: "Ditahan", hint: "Needs a decision before the parcel can move", hintBm: "Memerlukan keputusan", action: "Review", actionBm: "Semak", all: "/parcels?filter=exceptions" },
  processing: { title: "Ready to process", titleBm: "Untuk diproses", hint: "Registered parcels waiting to be sorted", hintBm: "Berdaftar, menunggu untuk diasingkan", action: "Process", actionBm: "Proses", all: "/parcels?filter=received" },
  verify: { title: "Ready to verify", titleBm: "Sahkan & sedia", hint: "Check the shelf and mark the parcel ready", hintBm: terms("Semak di rak, kemudian maklumkan pelajar"), action: "Verify", actionBm: "Sahkan", all: "/parcels?filter=processing" },
  ready: { title: "Ready for pickup", titleBm: "Sedia diambil", hint: terms("Waiting for the student to collect"), hintBm: terms("Menunggu pelajar mengambil"), action: "View", actionBm: "Lihat", all: "/parcels?filter=ready" },
  overdue: { title: "Overdue collection", titleBm: "Menunggu lebih 7 hari", hint: "Ready but uncollected — send a reminder", hintBm: "Sedia tetapi belum diambil — hantar peringatan", action: "Remind", actionBm: "Peringatkan", all: "/parcels?filter=ready" },
};

function greeting(bm: boolean) {
  const h = new Date().getHours();
  if (bm) return h < 12 ? "Selamat pagi" : h < 19 ? "Selamat petang" : "Selamat malam";
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export default function StaffToday() {
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [remoteQueue, setRemoteQueue] = useState<{ summary: QueueSummary; pages: QueuePage[] } | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const { bm, ago } = useT();
  const data = useData();
  const href = useStaffHref();
  const staff = data.staff[0];
  const centreId = staff?.collectionCentreId;
  const ps = data.parcels.filter((p) => !centreId || p.collectionCentreId === centreId);

  // One category model for both data sources (it mirrors backend/src/queue.ts), so the list is a
  // single tree keyed by category and parcel id: when the server queue arrives or refreshes, rows
  // update in place instead of being replaced — a tap in progress keeps its target.
  const categoryOf = (p: Parcel): QueueCategory | null => {
    if (!p.studentId && p.status !== "collected") return "match";
    if (p.status === "on_hold") return "hold";
    if (p.status === "received" && p.studentId) return "processing";
    if (p.status === "processing") return "verify";
    if (p.status === "ready" && p.readyAt && daysSince(p.readyAt) > 7) return "overdue";
    if (p.status === "ready") return "ready";
    return null;
  };
  const place = useStaffPlace();
  const localGroups = new Map<QueueCategory, Parcel[]>(CATEGORIES.map((c) => [c, []]));
  for (const p of ps) {
    const c = categoryOf(p);
    if (c) localGroups.get(c)!.push(p);
  }
  for (const list of localGroups.values()) list.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
  const studentName = (id: string | null) => data.students.find((x) => x.id === id)?.name ?? null;
  const shelf = (id: string | null) => {
    const loc = data.locations.find((x) => x.id === id);
    return loc ? shortLocation(loc) : null;
  };
  const rowsFor = (c: QueueCategory): QueueRow[] => {
    const remote = remoteQueue?.pages.find((page) => page.category === c);
    if (remote) return remote.items.map((t) => ({ id: t.id, trackingNumber: t.trackingNumber, who: t.recipient ?? `Label: ${t.labelName}`, shelf: t.location, at: c === "overdue" || c === "ready" ? (t.readyAt ?? t.updatedAt) : t.receivedAt }));
    return localGroups.get(c)!.slice(0, PREVIEW_LIMIT).map((p) => ({ id: p.id, trackingNumber: p.trackingNumber, who: studentName(p.studentId) ?? `Label: ${p.labelName}`, shelf: shelf(p.storageLocationId), at: c === "overdue" || c === "ready" ? (p.readyAt ?? p.updatedAt) : p.receivedAt }));
  };
  const remoteCounts = remoteQueue?.summary.counts;
  const countOf = (c: QueueCategory) => (remoteCounts ? (c === "match" ? remoteCounts.matching : c === "ready" ? remoteCounts.ready - remoteCounts.overdue : remoteCounts[c]) : localGroups.get(c)!.length);
  const inFilter = (c: QueueCategory) => queueFilter === "all" || (queueFilter === "processing" ? c === "processing" || c === "verify" : queueFilter === "ready" ? c === "ready" || c === "overdue" : c === "match" || c === "hold");
  const sum = (cs: QueueCategory[]) => cs.reduce((t, c) => t + countOf(c), 0);
  const filterCounts: Record<QueueFilter, number> = { all: sum(["match", "hold", "processing", "verify", "overdue"]), processing: sum(["processing", "verify"]), ready: sum(["ready", "overdue"]), exceptions: sum(["match", "hold"]) };
  const visible = CATEGORIES.filter((c) => inFilter(c) && countOf(c) > 0);

  // Refetch the server queue whenever live sync brings fresh data. Only the newest response is applied;
  // existing rows stay on screen while a refresh is in flight.
  const lastUpdatedAt = useLiveSync((st) => st.lastUpdatedAt);
  const latestRequest = useRef(0);
  useEffect(() => {
    if (getServiceMode() !== "api") return;
    const seq = ++latestRequest.current;
    void Promise.all([fetchQueueSummary(), ...CATEGORIES.map((category) => fetchQueuePage(category, PREVIEW_LIMIT))])
      .then(([summary, ...pages]) => {
        if (seq !== latestRequest.current) return;
        setRemoteQueue({ summary, pages: pages as QueuePage[] });
        setQueueError(null);
      })
      .catch((error: unknown) => {
        if (seq === latestRequest.current) setQueueError(error instanceof Error ? error.message : "Queue could not be loaded.");
      });
  }, [lastUpdatedAt]);

  return (
    <>
      <header className="mb-4">
        <p className="hidden text-sm text-muted sm:block">{[place.name, place.site].filter(Boolean).join(" · ")}</p>
        <h1 className="text-lg font-semibold tracking-tight sm:mt-0.5 sm:text-2xl">{greeting(bm)}, {staff?.name}</h1>
      </header>

      <div className="grid grid-cols-2 gap-2 sm:max-w-md">
        <Link href={href("/register")} className="flex min-h-12 min-w-0 items-center gap-2 rounded-2xl bg-brand-2 px-3 text-white shadow-sm transition active:scale-[0.98] active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-2 sm:min-h-14">
          <PackageIcon className="size-5 shrink-0" aria-hidden />
          <span className="min-w-0 text-[14px] font-semibold leading-5">{bm ? "Daftar bungkusan" : "Register parcel"}</span>
        </Link>
        <Link href={href("/scan")} className="flex min-h-12 min-w-0 items-center gap-2 rounded-2xl bg-surface px-3 text-ink shadow-sm transition active:scale-[0.98] active:bg-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-2 sm:min-h-14">
          <QrCodeIcon className="size-5 shrink-0 text-brand-2" aria-hidden />
          <span className="min-w-0 text-[14px] font-semibold leading-5">{bm ? "Serah bungkusan" : "Scan pickup QR"}</span>
        </Link>
        <Link href={href("/parcels")} className="flex min-h-12 min-w-0 items-center gap-2 rounded-2xl bg-surface px-3 text-ink shadow-sm transition active:scale-[0.98] active:bg-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-2 sm:min-h-14">
          <MagnifyingGlassIcon className="size-5 shrink-0 text-muted" aria-hidden />
          <span className="min-w-0 text-[14px] font-medium leading-5">{bm ? "Cari bungkusan" : "Find parcel"}</span>
        </Link>
        <Link href={href("/parcels?filter=exceptions")} className="flex min-h-12 min-w-0 items-center gap-2 rounded-2xl bg-surface px-3 text-ink shadow-sm transition active:scale-[0.98] active:bg-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-2 sm:min-h-14">
          <WarningIcon className={cn("size-5 shrink-0", filterCounts.exceptions ? "text-warning" : "text-muted")} aria-hidden />
          <span className="min-w-0 flex-1 text-[14px] font-medium leading-5">{bm ? "Pengecualian" : "Exceptions"}</span>
          <span className={cn("rounded-full px-2 py-0.5 text-[12px] font-semibold tabular-nums", filterCounts.exceptions ? "bg-warning-bg text-warning" : "bg-bg text-muted")}>{filterCounts.exceptions}</span>
        </Link>
      </div>

      <div className="mb-2 mt-4 flex items-baseline justify-between gap-3 sm:mb-3 sm:mt-6">
        <h2 className="text-[20px] font-bold tracking-[-0.01em] text-ink">{bm ? "Tugas kakitangan" : "Staff tasks"}</h2>
      </div>
      <div role="tablist" aria-label={bm ? "Tapis kerja hari ini" : "Filter today's work"} className="-mx-4 mb-3 flex max-w-[calc(100%+2rem)] gap-1.5 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none] [&>*]:shrink-0 sm:mx-0 sm:max-w-none sm:flex-wrap sm:gap-1.5 sm:overflow-visible sm:px-0">
        {(["all", "processing", "ready", "exceptions"] as const).map((filter) => {
          const label = filter === "all" ? (bm ? "Semua" : "All") : filter === "processing" ? (bm ? "Proses" : "Processing") : filter === "ready" ? (bm ? "Sedia" : "Ready") : (bm ? "Pengecualian" : "Exceptions");
              return <button key={filter} type="button" role="tab" aria-selected={queueFilter === filter} aria-label={`${label}: ${filterCounts[filter]}`} onClick={() => setQueueFilter(filter)} className={cn("min-h-10 rounded-full border px-3 text-xs font-semibold transition active:scale-[0.98] sm:min-h-11 sm:px-4", queueFilter === filter ? "border-ink bg-ink text-surface shadow-sm" : "border-line bg-surface text-muted hover:border-muted hover:text-ink")}>{label} <span className="ml-1 tabular-nums">{filterCounts[filter]}</span></button>;
        })}
      </div>
      {queueError && !remoteQueue && <p role="alert" className="mb-2 text-sm text-brand">{queueError}</p>}
      {visible.length === 0 ? (
        <p className="rounded-xl bg-surface py-6 text-center text-sm text-muted">{bm ? "Tiada dalam paparan ini." : "Nothing in this view."}</p>
      ) : (
        <div className="space-y-6">
          {visible.map((c) => {
            const meta = SECTION[c];
            const count = countOf(c);
            return (
              <section key={c} aria-labelledby={`today-${c}`}>
                <div className="flex items-baseline justify-between gap-3 px-1 pb-1.5">
                  <h3 id={`today-${c}`} className="text-[15px] font-semibold text-ink">
                    {bm ? meta.titleBm : meta.title} <span className="ml-0.5 font-normal tabular-nums text-muted">{count}</span>
                  </h3>
                  {count > PREVIEW_LIMIT && <Link href={href(meta.all)} className="shrink-0 py-1 text-[15px] text-brand-2">{bm ? "Lihat semua" : "See all"}</Link>}
                </div>
                <ul className="divide-y divide-line overflow-hidden rounded-xl bg-surface">
                  {rowsFor(c).map((row) => (
                    <li key={row.id}>
                      <Link href={parcelHref(href, row.id)} className="flex min-h-[60px] items-center gap-3 px-4 py-2.5 active:bg-bg">
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-mono text-[15px] font-semibold">{row.trackingNumber}</span>
                            {row.shelf ? (
                              <span className="shrink-0 rounded-md bg-brand-2/10 px-1.5 py-0.5 font-mono text-[12px] font-semibold text-brand-2" aria-label={`${bm ? "Rak" : "Shelf"} ${row.shelf}`}>{row.shelf}</span>
                            ) : (
                              <span className="shrink-0 rounded-md bg-bg px-1.5 py-0.5 text-[12px] font-medium text-muted">{bm ? "Tiada rak" : "No shelf"}</span>
                            )}
                          </span>
                          <span className="line-clamp-2 block text-[13px] leading-snug text-muted">{row.who} · {ago(row.at)}</span>
                        </span>
                        <span className="shrink-0 text-[15px] text-brand-2">{bm ? meta.actionBm : meta.action}</span>
                        <CaretRightIcon className="size-4 shrink-0 text-muted/60" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
                <p className="px-1 pt-1.5 text-[12px] text-muted">{bm ? meta.hintBm : meta.hint}</p>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
