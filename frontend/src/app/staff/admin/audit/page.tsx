"use client";

import { useMemo, useState } from "react";
import type { UnifiedAuditRecord } from "@/lib/domain/audit-export";
import { orgDay, orgDayEnd, orgDayStart } from "@/lib/org-days";
import { adminDownload } from "@/lib/services/api-client";
import { hasPermission } from "@/lib/services/use-admin-access";
import { ActionError, AdminFrame, DataTable, fmtDate, Loading, useAdmin } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";

interface Page { items: UnifiedAuditRecord[]; total: number; page: number; pageCount: number }

export default function AuditPage() {
  const [from, setFrom] = useState(() => orgDay(new Date(Date.now() - 30 * 864e5)));
  const [to, setTo] = useState(() => orgDay(new Date()));
  const [source, setSource] = useState("");
  const [actions, setActions] = useState("");
  const [centreId, setCentreId] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const q = useMemo(() => new URLSearchParams(Object.entries({ from: orgDayStart(from).toISOString(), to: orgDayEnd(to).toISOString(), source, actions, centreId }).filter(([, v]) => v)).toString(), [from, to, source, actions, centreId]);
  const view = useAdmin<Page>(from <= to ? `/audit?${q}&page=${page}&pageSize=50` : null);

  async function download(format: "csv" | "json") {
    setError(null);
    const r = await adminDownload(`/audit/export?${q}&format=${format}`);
    if (!r.ok) return setError(r.error.message);
    const url = URL.createObjectURL(r.value.blob);
    Object.assign(document.createElement("a"), { href: url, download: format === "json" ? r.value.filename.replace(/\.csv$/, ".json") : r.value.filename }).click();
    URL.revokeObjectURL(url);
  }

  return (
    <AdminFrame title="Audit search & export" description="Parcel and security events for your centres. Codes, tokens, emails, ID numbers and names are redacted; every export is itself audited." permission="audit.view">
      {(access) => (
        <div className="space-y-4">
          <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" onSubmit={(e) => e.preventDefault()} aria-label="Audit filters">
            <Field label="From" htmlFor="a-from"><Input id="a-from" type="date" value={from} max={to} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></Field>
            <Field label="To" htmlFor="a-to"><Input id="a-to" type="date" value={to} min={from} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></Field>
            <Field label="Source" htmlFor="a-src"><Select id="a-src" value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }}><option value="">All</option><option value="operations">Parcel operations</option><option value="security">Security</option></Select></Field>
            <Field label="Event types" htmlFor="a-act" hint='e.g. "pickup." or "auth.login_failed"'><Input id="a-act" value={actions} onChange={(e) => { setActions(e.target.value); setPage(1); }} /></Field>
            <Field label="Centre" htmlFor="a-centre"><Select id="a-centre" value={centreId} onChange={(e) => { setCentreId(e.target.value); setPage(1); }}><option value="">All my centres</option>{access.centres.filter((c) => access.permissions["audit.view"]?.includes(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          </form>
          {hasPermission(access, "audit.export") && (
            <div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={() => download("csv")}>Export CSV</Button><Button variant="secondary" onClick={() => download("json")}>Export JSON</Button><span className="self-center text-xs text-muted">Bounded to 5,000 rows; truncation is stated in the file.</span></div>
          )}
          <ActionError message={error} />
          {view.error ? <Alert tone="danger" live>{view.error}</Alert> : view.loading && !view.data ? <Loading /> : (
            <div aria-busy={view.loading}>
              <DataTable caption={`${view.data?.total ?? 0} events`} columns={["When", "Source", "Event", "Actor", "Detail"]} rows={(view.data?.items ?? []).map((r) => [fmtDate(r.at), r.source, <span key="a" className="font-mono text-xs">{r.action}</span>, <span key="b" className="font-mono text-xs">{r.actorId}</span>, r.detail])} empty="No events match." />
              {view.data && view.data.pageCount > 1 && (
                <nav aria-label="Audit pages" className="mt-3 flex items-center justify-between text-sm">
                  <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
                  <span aria-live="polite">Page {view.data.page} of {view.data.pageCount}</span>
                  <Button variant="secondary" disabled={page >= view.data.pageCount} onClick={() => setPage(page + 1)}>Next</Button>
                </nav>
              )}
            </div>
          )}
        </div>
      )}
    </AdminFrame>
  );
}
