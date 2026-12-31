"use client";

import { ClockCounterClockwiseIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { tk } from "@/lib/staff/i18n";

import { useEffect, useState } from "react";
import { useViewer } from "@/lib/demo/hooks";
import { listOutbox, type OutboxEntry } from "@/lib/services/api-client";
import { useT } from "@/components/staff/staff-language";
import { cn } from "@/lib/cn";
import { PageHeader } from "@/components/staff/staff-nav";
import { Alert, EmptyState } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { HistoryLoading, Pager, useHistoryPage } from "@/components/staff/history-pager";
import { Card, SectionTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { operationsMetrics } from "@/lib/domain/metrics";
import { useData } from "@/lib/demo/hooks";
import { useLiveSync } from "@/lib/services/live-sync";

const ACTION_LABEL: Record<string, string> = {
  "parcel.registered": tk("Registered"),
  "parcel.bulk_imported": tk("CSV import"),
  "system.fixture_migrated": tk("System"),
  "parcel.status_changed": tk("Status"),
  "parcel.processing": tk("Processing started"),
  "parcel.storage_assigned": tk("Shelf"),
  "parcel.recipient_changed": tk("Recipient"),
  "parcel.ready": tk("Ready"),
  "pickup.verified": tk("Verified"),
  "pickup.rejected": tk("Rejected"),
  "pickup.collected": tk("Collected"),
  "notification.reminder": tk("Reminder"),
};

const EMAIL_TONE: Record<OutboxEntry["status"], string> = {
  sent: "bg-success-bg text-brand",
  pending: "bg-warning-bg text-brand",
  failed: "bg-danger-bg text-brand",
};

export default function ActivityPage() {
  const { t, when } = useT();
  const viewer = useViewer();
  const data = useData();
  const staffCentre = data.staff.find((s) => s.id === viewer?.subjectId)?.collectionCentreId ?? data.staff[0]?.collectionCentreId;
  const metrics = operationsMetrics(data, staffCentre);
  const [query, setQuery] = useState("");
  const [action, setAction] = useState("");
  const [outbox, setOutbox] = useState<OutboxEntry[] | null>(null);
  const [outboxError, setOutboxError] = useState<string | null>(null);
  const lastUpdatedAt = useLiveSync((state) => state.lastUpdatedAt);

  const loadOutbox = async () => {
    try {
      setOutbox(await listOutbox());
      setOutboxError(null);
    } catch (e) {
      setOutboxError(e instanceof Error ? e.message : tk("Couldn't load email delivery status."));
    }
  };

  useEffect(() => {
    // Email delivery status only exists on the server.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (viewer?.role === "staff") void loadOutbox();
  }, [viewer]);

  useEffect(() => {
    if (viewer?.role !== "staff" || !lastUpdatedAt) return;
    const timer = window.setTimeout(() => void loadOutbox(), 0);
    return () => window.clearTimeout(timer);
  }, [lastUpdatedAt, viewer]);

  const [pageNo, setPageNo] = useState(1);
  const { page, loading, error, retry } = useHistoryPage("activity", { q: query, filter: action, page: pageNo });
  const rows = page?.items ?? [];

  return (
    <>
      <PageHeader title={t("Activity")} subtitle={t("Audit history of every parcel action, and the delivery status of student emails.")} />

      <section aria-labelledby="metrics-heading" className="mb-6">
        <SectionTitle id="metrics-heading" title={t("Operational measures")} />
        <div className="grid grid-cols-2 gap-px overflow-hidden border border-line bg-line sm:grid-cols-4">
          {[
            [t("Intake exceptions"), metrics.intakeExceptionRate, "%"],
            [t("Registration → processing"), metrics.averageRegistrationToProcessingMinutes, " min"],
            [t("Ready → collection"), metrics.averageReadyToCollectionMinutes, " min"],
            [t("Overdue collection"), metrics.overdueCollectionRate, "%"],
          ].map(([label, value, suffix]) => <div key={String(label)} className="bg-surface p-3"><p className="text-xs text-muted">{label}</p><p className="mt-1 text-xl font-semibold tabular-nums">{typeof value === "number" ? `${suffix === "%" ? Math.round(value * 100) : Math.round(value)}${suffix}` : "—"}</p></div>)}
        </div>
        <p className="mt-2 text-xs text-muted">{t("Metrics use recorded events only. Shelf-search success will appear after search attempts are recorded.")}</p>
      </section>

      <div className="mb-3 grid gap-2 sm:grid-cols-[1fr_200px]">
        <label className="sr-only" htmlFor="activity-q">{t("Filter by tracking number")}</label>
        <Input id="activity-q" placeholder={t("Filter by tracking number")} value={query} onChange={(e) => { setQuery(e.target.value); setPageNo(1); }} className="h-12 font-mono uppercase placeholder:font-sans placeholder:normal-case" />
        <label className="sr-only" htmlFor="activity-action">{t("Filter by action")}</label>
        <Select id="activity-action" value={action} onChange={(e) => { setAction(e.target.value); setPageNo(1); }} className="h-12">
          <option value="">{t("All actions")}</option>
          {Object.entries(ACTION_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
        </Select>
      </div>

      {error ? (
        <Alert tone="danger" live title={t("Couldn't load activity.")}>
          {t(error)} <Button variant="secondary" className="mt-2" onClick={retry}>{t("Try again")}</Button>
        </Alert>
      ) : !page && loading ? (
        <HistoryLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={ClockCounterClockwiseIcon} title={t("No matching activity")} />
      ) : (
        <div aria-busy={loading} className={loading ? "opacity-60 transition-opacity" : undefined}>
          <Card className="divide-y divide-line">
            {rows.map(({ event: a, trackingNumber, actorName }) => (
              <div key={a.id} className="grid gap-2 px-4 py-3 text-sm sm:grid-cols-[minmax(140px,180px)_minmax(0,1fr)_auto] sm:items-baseline sm:gap-4">
                <span className="w-fit min-w-0 break-words rounded-full bg-brand-2/10 px-2.5 py-0.5 text-xs font-semibold text-brand-2">{t(ACTION_LABEL[a.action] ?? a.action.replaceAll("_", " "))}</span>
                <span className="min-w-0">
                  {trackingNumber && <span className="mr-2 font-mono text-xs text-muted">{trackingNumber}</span>}
                  {a.detail}
                  <span className="block text-xs text-muted">{t("by")} {t(actorName)}</span>
                </span>
                <span className="text-xs text-muted sm:text-right">{when(a.at)}</span>
              </div>
            ))}
          </Card>
          {page && <Pager page={page} onPage={(p) => { setPageNo(p); window.scrollTo({ top: 0 }); }} label={t("Activity pages")} />}
        </div>
      )}

      {viewer?.role === "staff" && (
        <section className="mt-8" aria-labelledby="outbox-h">
          <SectionTitle id="outbox-h" title={t("Student emails")} />
          {outboxError && <Alert tone="danger">{t(outboxError)}</Alert>}
          {outbox && outbox.length === 0 && <EmptyState icon={EnvelopeSimpleIcon} title={t("No emails sent yet")}>{t("Emails go out when a parcel is verified ready, and for reminders.")}</EmptyState>}
          {outbox && outbox.length > 0 && (
            <Card className="divide-y divide-line">
              {outbox.map((m) => (
                <div key={m.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{m.subject}</span>
                    <span className="block truncate text-xs text-muted">{t("To")} {m.recipient} · {when(m.createdAt)}{m.lastError ? ` · ${m.lastError}` : ""}{m.status === "pending" && m.nextAttemptAt ? ` · ${t("next try")} ${when(m.nextAttemptAt)}` : ""}</span>
                  </span>
                  <span className={cn("w-fit rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize", EMAIL_TONE[m.status])}>
                    {t(m.status)}{m.status !== "sent" && m.attempts ? ` (${m.attempts} ${t("tries")})` : ""}
                  </span>
                </div>
              ))}
            </Card>
          )}
        </section>
      )}
    </>
  );
}
