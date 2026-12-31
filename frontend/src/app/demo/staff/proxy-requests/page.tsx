"use client";

import { useState } from "react";
import { UsersThreeIcon } from "@phosphor-icons/react";
import { PageHeader } from "@/components/staff/staff-nav";
import { useT } from "@/components/staff/staff-language";
import { Alert, EmptyState } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { effectiveProxyStatus } from "@/lib/domain/engine";
import { useData } from "@/lib/demo/hooks";
import { services } from "@/lib/services";
import { useOnline } from "@/lib/staff/device";
import { tk } from "@/lib/staff/i18n";
import type { ProxyRequest } from "@/lib/types";
import { cn } from "@/lib/cn";

const STATUS: Record<ProxyRequest["status"], { label: string; tone: string }> = {
  pending: { label: tk("Waiting for review"), tone: "bg-warning-bg text-brand" },
  approved: { label: tk("Approved"), tone: "bg-success-bg text-brand" },
  rejected: { label: tk("Not approved"), tone: "bg-danger-bg text-brand" },
  expired: { label: tk("Expired"), tone: "bg-bg text-meta" },
  cancelled: { label: tk("Cancelled by student"), tone: "bg-bg text-meta" },
  used: { label: tk("Collected"), tone: "bg-bg text-meta" },
};

/**
 * Staff review of "someone else will collect" requests. Live from the snapshot
 * (auto-refreshes), this centre only, and never shows the approval code — the
 * collector must present it at the counter.
 */
export default function ProxyRequestsPage() {
  const data = useData();
  const online = useOnline();
  const { t, when } = useT();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const now = new Date();
  const rank = (r: ProxyRequest) => (effectiveProxyStatus(r, now) === "pending" ? 0 : effectiveProxyStatus(r, now) === "approved" ? 1 : 2);
  const requests = [...data.proxyRequests].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt));

  async function review(id: string, status: "approved" | "rejected", why?: string) {
    setBusy(id);
    setError(null);
    const r = await services.proxy.review(id, { status, reason: why });
    setBusy(null);
    if (!r.ok) return setError(r.error.message);
    setRejecting(null);
    setReason("");
  }

  return (
    <>
      <PageHeader title={t("Pickup requests")} subtitle={t("Review requests from someone collecting a parcel for a student.")} />
      {error && <Alert tone="danger" live className="mb-3">{t(error)}</Alert>}
      {!requests.length ? (
        <EmptyState icon={UsersThreeIcon} title={t("No pickup requests yet")} />
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-xl bg-surface">
          {requests.map((r) => {
            const parcel = data.parcels.find((p) => p.id === r.parcelId);
            const student = data.students.find((s) => s.id === r.studentId);
            const status = effectiveProxyStatus(r, now);
            return (
              <li key={r.id} className="py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-mono font-semibold">{parcel?.trackingNumber ?? "—"}</p>
                    <p className="text-sm [overflow-wrap:anywhere]">
                      <span className="text-muted">{t("Collector")}:</span> <span className="font-medium">{r.proxyName}</span>
                      <span className="text-muted"> · {t("For")} {student?.name ?? "—"}</span>
                    </p>
                    <p className="text-xs text-muted">
                      {r.identityDetails ? `${t("Identity details")}: ${r.identityDetails} · ` : ""}
                      {status === "used" && r.usedAt ? `${t("Collected")} ${when(r.usedAt)}` : `${t("Valid until")} ${when(r.expiresAt)}`}
                    </p>
                    {status === "rejected" && r.rejectionReason && <p className="mt-1 text-xs text-brand">{t("Reason")}: {r.rejectionReason}</p>}
                  </div>
                  <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold", STATUS[status].tone)}>{t(STATUS[status].label)}</span>
                </div>
                {status === "approved" && <p className="mt-2 text-xs text-muted">{t("At pickup, choose “Someone else” and enter the code the collector presents.")}</p>}
                {status === "pending" && (rejecting === r.id ? (
                  <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) void review(r.id, "rejected", reason.trim()); }}>
                    <Field label={t("Reason for not approving")} htmlFor={`reason-${r.id}`}>
                      <Input id={`reason-${r.id}`} value={reason} onChange={(e) => setReason(e.target.value)} className="h-11" autoFocus required maxLength={280} />
                    </Field>
                    <div className="flex gap-2">
                      <Button type="submit" variant="danger" disabled={!reason.trim() || busy === r.id || !online}>{t("Confirm rejection")}</Button>
                      <Button type="button" variant="ghost" onClick={() => { setRejecting(null); setReason(""); }}>{t("Cancel")}</Button>
                    </div>
                  </form>
                ) : (
                  <div className="mt-3 flex gap-2">
                    <Button disabled={busy === r.id || !online} onClick={() => review(r.id, "approved")}>{t("Approve")}</Button>
                    <Button variant="secondary" disabled={busy === r.id} onClick={() => setRejecting(r.id)}>{t("Reject")}</Button>
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
