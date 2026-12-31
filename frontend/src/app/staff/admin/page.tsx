"use client";

import { useMemo, useState } from "react";
import type { AnalyticsReport } from "@/lib/domain/analytics";
import { STATUS_LABEL } from "@/lib/domain/format";
import { PARCEL_STATUSES } from "@/lib/types";
import { adminDownload } from "@/lib/services/api-client";
import { hasPermission } from "@/lib/services/use-admin-access";
import { orgDay, orgDayEnd, orgDayStart } from "@/lib/org-days";
import { ActionError, AdminFrame, DataTable, fmtDate, fmtMinutes, Loading, Stat, TrendChart, useAdmin } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";

const DAY = 864e5;
const startOf = (day: string) => orgDayStart(day).toISOString();
const endOf = (day: string) => orgDayEnd(day).toISOString();

interface TablePage { items: { parcelId: string; trackingNumber: string; centreId: string; status: keyof typeof STATUS_LABEL; receivedAt: string; closedAt: string | null; dwellMinutes: number; matched: boolean }[]; total: number; page: number; pageCount: number }

export default function OperationsDashboard() {
  const [from, setFrom] = useState(() => orgDay(new Date(Date.now() - 29 * DAY)));
  const [to, setTo] = useState(() => orgDay(new Date()));
  const [centreId, setCentreId] = useState("");
  const [status, setStatus] = useState("");
  const [granularity, setGranularity] = useState<"day" | "week" | "month">("day");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [exportError, setExportError] = useState<string | null>(null);
  const query = useMemo(() => new URLSearchParams(Object.entries({ from: startOf(from), to: endOf(to), centreId, status, granularity }).filter(([, v]) => v)).toString(), [from, to, centreId, status, granularity]);
  const report = useAdmin<AnalyticsReport>(from <= to ? `/analytics?${query}` : null);
  const table = useAdmin<TablePage>(from <= to ? `/analytics/parcels?${query}&page=${page}&pageSize=20${search ? `&search=${encodeURIComponent(search)}` : ""}` : null);

  async function exportCsv() {
    setExportError(null);
    const r = await adminDownload(`/analytics/export?${query}`);
    if (!r.ok) return setExportError(r.error.message);
    const url = URL.createObjectURL(r.value.blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: r.value.filename });
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <AdminFrame title="Operations dashboard" description="Parcel volumes, waiting times and workload for the centres you're authorised to see." permission="analytics.view">
      {(access) => {
        const centres = access.centres.filter((c) => access.permissions["analytics.view"]?.includes(c.id));
        const r = report.data;
        return (
          <div className="space-y-5">
            <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" onSubmit={(e) => e.preventDefault()} aria-label="Dashboard filters">
              <Field label="From" htmlFor="f-from"><Input id="f-from" type="date" value={from} max={to} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></Field>
              <Field label="To" htmlFor="f-to"><Input id="f-to" type="date" value={to} min={from} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></Field>
              <Field label="Collection centre" htmlFor="f-centre">
                <Select id="f-centre" value={centreId} onChange={(e) => { setCentreId(e.target.value); setPage(1); }}>
                  <option value="">All my centres</option>
                  {centres.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="Parcel status" htmlFor="f-status">
                <Select id="f-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
                  <option value="">Any status</option>
                  {PARCEL_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                </Select>
              </Field>
              <Field label="Group by" htmlFor="f-gran">
                <Select id="f-gran" value={granularity} onChange={(e) => setGranularity(e.target.value as typeof granularity)}>
                  <option value="day">Day</option><option value="week">Week</option><option value="month">Month</option>
                </Select>
              </Field>
            </form>
            {from > to && <Alert tone="warning" live>The start date must be on or before the end date.</Alert>}
            {report.error && <Alert tone="danger" live title="Couldn't load the dashboard.">{report.error}</Alert>}
            {report.loading && !r ? <Loading label="Loading metrics…" /> : r && (
              <>
                <section aria-label="Summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Stat label="Received" value={r.totals.received} hint="in range" />
                  <Stat label="Processed" value={r.totals.processed} hint="in range" />
                  <Stat label="Collected" value={r.totals.collected} hint="in range" />
                  <Stat label="Returned to sender" value={r.totals.returned} hint="in range" />
                  <Stat label="Waiting now" value={r.totals.readyNow} hint="ready for collection" />
                  <Stat label="Unclaimed now" value={r.totals.unclaimedNow} hint="past collection deadline" />
                  <Stat label="Avg processing" value={fmtMinutes(r.averages.processingMinutes)} hint="received → processing" />
                  <Stat label="Avg wait to collect" value={fmtMinutes(r.averages.collectionWaitMinutes)} hint="ready → collected" />
                  <Stat label="Avg dwell" value={fmtMinutes(r.averages.dwellMinutes)} hint="received → collected/returned" />
                  <Stat label="Rejected QR codes" value={r.totals.failedQrVerifications ?? "—"} hint="in range" />
                  <Stat label="Emails sent" value={r.notifications?.sent ?? "—"} hint={`${r.notifications?.failed ?? 0} failed · ${r.notifications?.pending ?? 0} pending`} />
                </section>
                <TrendChart points={r.trend.map((t) => ({ bucket: t.bucket, received: t.received, collected: t.collected }))} />
                <DataTable caption="Workload and shelf occupancy by centre" columns={["Centre", "Received", "Collected", "Waiting", "Shelf occupancy"]} rows={r.centres.map((c) => [c.centreName, c.received, c.collected, c.waiting, c.occupancy === null ? "—" : `${c.occupancy}% (${c.storedNow}/${c.shelfSlots})`])} />
              </>
            )}
            <section aria-labelledby="ops-table" className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 id="ops-table" className="text-lg font-semibold">Parcels (de-identified)</h2>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-56"><Field label="Search tracking number" htmlFor="ops-search"><Input id="ops-search" type="search" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></Field></div>
                  {hasPermission(access, "analytics.export") && <Button variant="secondary" onClick={exportCsv}>Export CSV</Button>}
                </div>
              </div>
              <ActionError message={exportError} />
              {table.error ? <Alert tone="danger" live>{table.error}</Alert> : table.loading && !table.data ? <Loading /> : (
                <div aria-busy={table.loading}>
                  <DataTable caption={`${table.data?.total ?? 0} parcels`} columns={["Tracking", "Centre", "Status", "Received", "Closed", "Dwell", "Matched"]} rows={(table.data?.items ?? []).map((i) => [<span key="t" className="font-mono">{i.trackingNumber}</span>, centres.find((c) => c.id === i.centreId)?.name ?? i.centreId, STATUS_LABEL[i.status], fmtDate(i.receivedAt), fmtDate(i.closedAt), fmtMinutes(i.dwellMinutes), i.matched ? "Yes" : "No"])} empty="No parcels match these filters." />
                  {table.data && table.data.pageCount > 1 && (
                    <nav aria-label="Parcel table pages" className="mt-3 flex items-center justify-between text-sm">
                      <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
                      <span aria-live="polite">Page {table.data.page} of {table.data.pageCount}</span>
                      <Button variant="secondary" disabled={page >= table.data.pageCount} onClick={() => setPage(page + 1)}>Next</Button>
                    </nav>
                  )}
                </div>
              )}
            </section>
          </div>
        );
      }}
    </AdminFrame>
  );
}
