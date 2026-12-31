"use client";

import { ArrowCounterClockwiseIcon, CheckCircleIcon, DownloadSimpleIcon, FileArrowUpIcon } from "@phosphor-icons/react";
import { tk } from "@/lib/staff/i18n";

import { useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, IMPORT_TEMPLATE, type ImportOutcome, type ImportReport } from "@/lib/domain/import";
import { services } from "@/lib/services";
import { PageHeader } from "@/components/staff/staff-nav";
import { Alert } from "@/components/ui/alert";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { toast } from "@/components/demo/toast";
import { cn } from "@/lib/cn";
import { useT } from "@/components/staff/staff-language";

const OUTCOME: Record<ImportOutcome, { label: string; tone: string; help: string }> = {
  imported: { label: tk("Matched"), tone: "bg-success-bg text-brand", help: tk("Registered to the student") },
  exception: { label: tk("Exception"), tone: "bg-warning-bg text-brand", help: tk("Registered unmatched for review") },
  duplicate: { label: tk("Duplicate"), tone: "bg-bg text-muted", help: tk("Skipped") },
  invalid: { label: tk("Invalid"), tone: "bg-danger-bg text-brand", help: tk("Skipped") },
};

type Stage = { kind: "idle" } | { kind: "preview"; file: string; csv: string; report: ImportReport } | { kind: "done"; file: string; report: ImportReport };

export default function ImportPage() {
  const base = usePathname().startsWith("/demo") ? "/demo/staff" : "/staff";
  const input = useRef<HTMLInputElement>(null);
  const { t, bm } = useT();
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<ImportOutcome | "">("");

  const templateHref = useMemo(() => `data:text/csv;charset=utf-8,${encodeURIComponent(IMPORT_TEMPLATE)}`, []);

  async function choose(file: File | undefined) {
    if (!file) return;
    setError(null);
    setFilter("");
    if (file.size > IMPORT_MAX_BYTES) return setError(t("That file is too large. Split it into files under 500 KB."));
    setBusy(true);
    const csv = await file.text();
    const res = await services.parcels.previewImport(csv);
    setBusy(false);
    if (input.current) input.current.value = "";
    if (!res.ok) return setError(res.error.message);
    setStage({ kind: "preview", file: file.name, csv, report: res.value });
  }

  async function commit() {
    if (stage.kind !== "preview") return;
    setBusy(true);
    setError(null);
    const res = await services.parcels.importCsv(stage.csv);
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    const s = res.value.report.summary;
    setFilter("");
    setStage({ kind: "done", file: stage.file, report: res.value.report });
    toast({ tone: "success", title: t("Import complete"), body: t("{matched} matched · {exceptions} sent to exceptions", { matched: s.imported, exceptions: s.exception }) });
  }

  const report = stage.kind === "idle" ? null : stage.report;
  const writable = report ? report.summary.imported + report.summary.exception : 0;
  const rows = report?.rows.filter((r) => !filter || r.outcome === filter) ?? [];

  return (
    <>
      <PageHeader
        title={t("Import parcels")}
        subtitle={t("Register a courier manifest in one go. Rows are matched to students by ID, then by name.")}
        actions={
          <a href={templateHref} download="unimail-import-template.csv" className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-brand-2/10 px-4 text-sm font-semibold text-brand-2">
            <DownloadSimpleIcon className="size-4" aria-hidden /> {t("Template")}
          </a>
        }
      />

      {stage.kind === "idle" && (
        <Card className="p-6">
          <label
            htmlFor="csv-file"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void choose(e.dataTransfer.files[0]);
            }}
            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-line px-4 py-10 text-center hover:border-brand-2/50 hover:bg-bg"
          >
            <FileArrowUpIcon className="size-8 text-brand-2" aria-hidden />
            <span className="font-semibold">{busy ? t("Checking file…") : t("Choose a CSV file or drop it here")}</span>
            <span className="text-sm text-muted">{t("Columns")}: tracking_number, courier, size, student_id, name, notes · {t("up to {n} rows", { n: IMPORT_MAX_ROWS })}</span>
          </label>
          <input ref={input} id="csv-file" type="file" accept=".csv,text/csv" className="sr-only" disabled={busy} onChange={(e) => void choose(e.target.files?.[0])} />
          <p className="mt-4 text-sm text-muted">
            {t("Nothing is saved until you review the preview. Unmatched parcels are registered without a student and appear under")}{" "}
            <span className="font-medium text-ink">{t("Parcels → Exceptions")}</span>.
          </p>
        </Card>
      )}

      {error && <Alert tone="danger" live className="mt-4">{error}</Alert>}

      {report && (
        <>
          {stage.kind === "done" ? (
            <Alert tone="success" live title={t("Import complete")} className="mb-4">
              {stage.file}: {t("{matched} parcels registered to students, {exceptions} sent to exceptions. Students aren't asked to visit until each parcel is verified ready.", { matched: report.summary.imported, exceptions: report.summary.exception })}
              <span className="mt-3 flex flex-wrap gap-2">
                {report.summary.exception > 0 && <ButtonLink size="sm" href={`${base}/parcels?filter=exceptions`}>{t("Review {n} exceptions", { n: report.summary.exception })}</ButtonLink>}
                <ButtonLink size="sm" variant="secondary" href={`${base}/parcels?filter=received`}>{t("View received parcels")}</ButtonLink>
              </span>
            </Alert>
          ) : (
            <p className="mb-4 text-sm text-muted">
              {t("Preview of")} <span className="font-medium text-ink">{stage.kind === "preview" && stage.file}</span>. {t("Nothing has been saved yet.")}
            </p>
          )}

          <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(Object.keys(OUTCOME) as ImportOutcome[]).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={filter === k}
                onClick={() => setFilter((f) => (f === k ? "" : k))}
                className={cn("rounded-xl bg-surface p-3 text-left transition-colors active:bg-bg", filter === k && "border-brand-2 ring-2 ring-brand-2/15")}
              >
                <span className="block text-2xl font-semibold tabular-nums">{report.summary[k]}</span>
                <span className="block text-sm font-medium">{t(OUTCOME[k].label)}</span>
                <span className="block text-xs text-muted">{t(OUTCOME[k].help)}</span>
              </button>
            ))}
          </div>

          <div className="mb-2 flex items-center justify-between gap-3">
            <label htmlFor="import-filter" className="sr-only">{t("Show rows")}</label>
            <Select id="import-filter" value={filter} onChange={(e) => setFilter(e.target.value as ImportOutcome | "")} className="h-9 max-w-48 text-sm">
              <option value="">{t("All {n} rows", { n: report.summary.total })}</option>
              {(Object.keys(OUTCOME) as ImportOutcome[]).map((k) => <option key={k} value={k}>{t(OUTCOME[k].label)} ({report.summary[k]})</option>)}
            </Select>
          </div>

          <Card className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-line text-left text-[13px] text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("Line")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Tracking")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Student")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("Result")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.line} className="align-top">
                    <td className="px-4 py-3 tabular-nums text-muted">{r.line}</td>
                    <td className="px-4 py-3">
                      <span className="font-mono font-semibold">{r.trackingNumber || "—"}</span>
                      <span className="block text-xs text-muted">{r.courier} · {r.size}</span>
                    </td>
                    <td className="px-4 py-3">
                      {r.studentName ?? (r.labelName || "—")}
                      <span className="block text-xs text-muted">{r.studentNumber ? `ID ${r.studentNumber}` : t("No student ID")}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={cn("inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold", OUTCOME[r.outcome].tone)}>{t(OUTCOME[r.outcome].label)}</span>
                      {r.reason && <span className="mt-1 block text-xs text-muted">{t(r.reason)}</span>}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td colSpan={4} className="px-4 py-6 text-center text-muted">{t("No rows in this category.")}</td></tr>
                )}
              </tbody>
            </table>
          </Card>

          <div className="mt-4 flex flex-wrap gap-2">
            {stage.kind === "preview" && (
              <Button variant="success" onClick={commit} disabled={busy || writable === 0}>
                <CheckCircleIcon className="size-4" aria-hidden /> {busy ? t("Importing…") : writable ? (bm ? `Import ${writable} bungkusan` : `Import ${writable} parcel${writable === 1 ? "" : "s"}`) : t("Nothing to import")}
              </Button>
            )}
            <Button variant="secondary" onClick={() => { setStage({ kind: "idle" }); setError(null); }} disabled={busy}>
              <ArrowCounterClockwiseIcon className="size-4" aria-hidden /> {stage.kind === "done" ? t("Import another file") : t("Choose another file")}
            </Button>
          </div>
        </>
      )}
    </>
  );
}
