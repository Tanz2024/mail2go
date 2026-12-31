"use client";

import { useState } from "react";
import { adminRequest } from "@/lib/services/api-client";
import { hasPermission } from "@/lib/services/use-admin-access";
import { ActionError, AdminFrame, DataTable, fmtDate, Loading, Stat, useAdmin } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

interface Rule { id: string; description: string; threshold: number; enabled: boolean; state: "ok" | "firing"; since: string | null; value: number | null; lastNotifiedAt: string | null }
interface View {
  health: { status: "ok" | "degraded" | "down"; checks: { name: string; status: "ok" | "warn" | "fail"; detail: string }[] };
  outbox: { pending: number; failed: number; sent: number };
  lastHour: Record<string, number>;
  workers: { name: string; at: string; ok: boolean; detail: string }[];
  rateLimiter: { kind: string; sharedAcrossInstances: string };
  backup: { lastSuccess: string | null; lastFailure: string | null };
  metrics: { scope: string; uptimeSeconds: number; routes: { route: string; count: number; errors5xx: number; avgMs: number; p95Ms: number | null }[] };
  alerts: { transport: string; rules: Rule[] };
}
const STATUS_TEXT = { ok: "OK", warn: "Warning", fail: "Failing", degraded: "Degraded", down: "Down", firing: "Firing" } as const;

export default function MonitoringPage() {
  const view = useAdmin<View>("/monitoring");
  const [error, setError] = useState<string | null>(null);
  return (
    <AdminFrame title="Monitoring & alerts" description="Service health, delivery backlog, security signals and alert rules." permission="monitoring.view">
      {(access) => view.loading && !view.data ? <Loading /> : view.error ? <Alert tone="danger" live>{view.error}</Alert> : view.data && (
        <div className="space-y-5">
          <Alert tone={view.data.health.status === "ok" ? "success" : view.data.health.status === "degraded" ? "warning" : "danger"} title={`Overall: ${STATUS_TEXT[view.data.health.status]}`}>
            Request metrics cover this API instance only (uptime {Math.round(view.data.metrics.uptimeSeconds / 60)} min). Rate limiter: {view.data.rateLimiter.kind}, shared {view.data.rateLimiter.sharedAcrossInstances}.
          </Alert>
          <ActionError message={error} />
          <section aria-label="Last hour" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Failed sign-ins" value={view.data.lastHour.failedLogins} hint="last hour" />
            <Stat label="Rejected QR codes" value={view.data.lastHour.failedQr} hint="last hour" />
            <Stat label="Rate-limited" value={view.data.lastHour.rateLimited} hint="last hour" />
            <Stat label="Denied actions" value={view.data.lastHour.denied} hint="last hour" />
            <Stat label="Emails pending" value={view.data.outbox.pending} />
            <Stat label="Emails failed" value={view.data.outbox.failed} />
            <Stat label="Workflow errors" value={view.data.lastHour.workflowErrors} hint="last hour" />
            <Stat label="Last backup" value={view.data.backup.lastSuccess ? fmtDate(view.data.backup.lastSuccess) : "Never"} hint={view.data.backup.lastFailure ? `last failure ${fmtDate(view.data.backup.lastFailure)}` : "local copy only"} />
          </section>
          <DataTable caption="Health checks" columns={["Check", "Status", "Detail"]} rows={view.data.health.checks.map((c) => [c.name, STATUS_TEXT[c.status], c.detail])} />
          <section aria-labelledby="alerts-h" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="alerts-h" className="text-lg font-semibold">Alert rules <span className="text-sm font-normal text-muted">(delivery: {view.data.alerts.transport})</span></h2>
              <Button variant="secondary" onClick={async () => { setError(null); const r = await adminRequest("/alerts/evaluate", { method: "POST" }); if (!r.ok) setError(r.error.message); view.reload(); }}>Evaluate now</Button>
            </div>
            <DataTable caption="Rules (an alert notifies once when it starts, again only after its repeat interval, and when it resolves)" columns={["Rule", "State", "Value", "Threshold", "Since", ""]} rows={view.data.alerts.rules.map((r) => [
              <span key="d"><span className="font-mono text-xs">{r.id}</span><br /><span className="text-muted">{r.description}</span></span>,
              r.enabled ? STATUS_TEXT[r.state] : "Disabled",
              r.value ?? "—",
              r.threshold,
              fmtDate(r.since),
              hasPermission(access, "alerts.manage") ? <Button key="e" size="sm" variant="ghost" onClick={async () => { const v = window.prompt(`New threshold for ${r.id}`, String(r.threshold)); if (v === null) return; const r2 = await adminRequest(`/alerts/rules/${r.id}`, { method: "PUT", body: { enabled: true, threshold: Number(v) } }); if (!r2.ok) setError(r2.error.message); view.reload(); }}>Edit</Button> : "",
            ])} />
          </section>
          <DataTable caption="Background workers" columns={["Worker", "Last run", "Result"]} rows={view.data.workers.map((w) => [w.name, fmtDate(w.at), `${w.ok ? "OK" : "Failed"} · ${w.detail}`])} empty="No worker has run yet." />
          <DataTable caption="Busiest API routes (this instance)" columns={["Route", "Requests", "5xx", "Avg ms", "p95 ms"]} rows={view.data.metrics.routes.slice(0, 15).map((r) => [<span key="r" className="font-mono text-xs">{r.route}</span>, r.count, r.errors5xx, r.avgMs, r.p95Ms ?? "—"])} />
        </div>
      )}
    </AdminFrame>
  );
}
