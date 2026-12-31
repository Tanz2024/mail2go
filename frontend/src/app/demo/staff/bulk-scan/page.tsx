"use client";

import { courierChoices } from "@/lib/organization";
import { BarcodeIcon, CheckCircleIcon, TrashIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { CameraScanner } from "@/components/staff/camera-scanner";
import { PageHeader } from "@/components/staff/staff-nav";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { cn } from "@/lib/cn";
import { services } from "@/lib/services";
import { COURIERS, type Courier, type ParcelSize } from "@/lib/types";
import { batchCsv, IMPORT_MAX_ROWS, type ImportReport } from "@/lib/domain/import";
import { normaliseTracking, SIZE_LABEL } from "@/lib/domain/format";
import { buzz, useOnline } from "@/lib/staff/device";
import { useT } from "@/components/staff/staff-language";

const STORE_KEY = "mail2go-batch-scan";

type Stage = { kind: "scanning" } | { kind: "review"; report: ImportReport } | { kind: "done"; summary: ImportReport["summary"] };

function loadBatch(): { codes: string[]; courier: Courier; size: ParcelSize } | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? "null");
    if (saved && Array.isArray(saved.codes) && COURIERS.includes(saved.courier) && ["S", "M", "L"].includes(saved.size)) return saved;
  } catch {}
  return null;
}

/**
 * Fast intake for a delivery batch. Scans are queued locally (kept through a reload), previewed through the
 * CSV import checks, then registered together. A batch never assigns a recipient: every parcel goes to Exceptions.
 */
export default function BulkScanPage() {
  const base = usePathname().startsWith("/demo") ? "/demo/staff" : "/staff";
  const { t } = useT();
  const online = useOnline();
  const [codes, setCodes] = useState<string[]>([]);
  const [courier, setCourier] = useState<Courier>("Other");
  const [size, setSize] = useState<ParcelSize>("M");
  const [manual, setManual] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<Stage>({ kind: "scanning" });
  const [scanKey, setScanKey] = useState(0);
  const [restored, setRestored] = useState(false);
  // Running totals across the batches registered in this visit.
  const [totals, setTotals] = useState({ completed: 0, exceptions: 0 });

  // Keep the batch through an accidental reload or a tab switch on a phone.
  useEffect(() => {
    const saved = loadBatch();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore the saved batch after hydration
    if (saved?.codes.length) { setCodes(saved.codes); setCourier(saved.courier); setSize(saved.size); }
    setRestored(true);
  }, []);
  useEffect(() => {
    if (!restored) return;
    try {
      if (codes.length) sessionStorage.setItem(STORE_KEY, JSON.stringify({ codes, courier, size }));
      else sessionStorage.removeItem(STORE_KEY);
    } catch {}
  }, [codes, courier, size, restored]);

  const add = (raw: string) => {
    const code = normaliseTracking(raw);
    if (!code) return;
    if (codes.includes(code)) { buzz(120); return setError(t("{code} is already in this batch.", { code })); }
    if (code.length < 6 || code.length > 40) { buzz(120); return setError(t("Tracking numbers must be 6–40 characters.")); }
    if (codes.length >= IMPORT_MAX_ROWS) return setError(t("A batch can hold up to {n} parcels. Register this batch, then start another.", { n: IMPORT_MAX_ROWS }));
    buzz(40);
    setError(null); setStage({ kind: "scanning" }); setCodes((items) => [code, ...items]);
    setScanKey((key) => key + 1);
  };

  const csv = useMemo(() => batchCsv([...codes].reverse(), courier, size), [codes, courier, size]);

  async function review() {
    if (!codes.length) return;
    setBusy(true); setError(null);
    const preview = await services.parcels.previewImport(csv);
    setBusy(false);
    if (!preview.ok) return setError(preview.error.message);
    setStage({ kind: "review", report: preview.value });
  }

  async function commit() {
    setBusy(true); setError(null);
    const result = await services.parcels.importCsv(csv);
    setBusy(false);
    if (!result.ok) return setError(result.error.message);
    const { summary } = result.value.report;
    setStage({ kind: "done", summary });
    setTotals((n) => ({ completed: n.completed + summary.imported, exceptions: n.exceptions + summary.exception }));
    setCodes([]);
  }

  const toSave = stage.kind === "review" ? stage.report.summary.imported + stage.report.summary.exception : 0;
  const skipped = stage.kind === "review" ? stage.report.rows.filter((r) => r.outcome === "duplicate" || r.outcome === "invalid") : [];

  return <>
    <PageHeader title={t("Batch barcode intake")} subtitle={t("Scan several courier labels, then review and register them together. Unmatched recipients go to Exceptions — students are not notified as ready.")} />
    {error && <Alert tone="danger" live className="mb-4">{error}</Alert>}
    {stage.kind === "done" && (
      <Alert tone="success" live title={t("Batch registered")} className="mb-4">
        {t("{n} parcels saved to Exceptions. Match each one to a student and assign a shelf there.", { n: stage.summary.imported + stage.summary.exception })}
        {stage.summary.duplicate + stage.summary.invalid > 0 && <> {t("{n} skipped.", { n: stage.summary.duplicate + stage.summary.invalid })}</>}
        <div className="mt-3"><ButtonLink size="sm" href={`${base}/parcels?filter=exceptions`}>{t("Open Exceptions")}</ButtonLink></div>
      </Alert>
    )}
    <div className="mb-4 flex flex-wrap gap-3 text-sm" aria-live="polite">
      <span className="rounded-full bg-success-bg px-3 py-1.5 text-success">{t("Completed")}: {totals.completed}</span>
      <span className="rounded-full bg-warning-bg px-3 py-1.5 text-warning">{t("Exceptions")}: {totals.exceptions}</span>
    </div>
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]">
      <section aria-labelledby="batch-scan-h">
        <h2 id="batch-scan-h" className="px-1 pb-1.5 text-[15px] font-semibold text-ink">{t("Scan labels")}</h2>
        <Card className="space-y-4 p-4 sm:p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-medium">{t("Courier")}<Select value={courier} onChange={(e) => { setCourier(e.target.value as Courier); setStage({ kind: "scanning" }); }} className="mt-1 h-11">{courierChoices(courier).map((item) => <option key={item}>{item}</option>)}</Select></label>
            <fieldset><legend className="text-sm font-medium">{t("Typical parcel size")}</legend><div className="mt-1 grid h-12 grid-cols-3 gap-0.5 rounded-xl bg-[#767680]/[0.12] p-0.5">{(["S", "M", "L"] as const).map((s) => <button key={s} type="button" aria-pressed={size === s} aria-label={t(SIZE_LABEL[s])} onClick={() => { setSize(s); setStage({ kind: "scanning" }); }} className={cn("rounded-[10px] text-[15px] font-semibold", size === s ? "bg-surface text-ink shadow-sm" : "text-muted")}>{s}</button>)}</div></fieldset>
          </div>
          <CameraScanner key={scanKey} kind="barcode" onScan={add} autoStart={codes.length > 0} startOnMount={codes.length > 0} startLabel={codes.length ? t("Scan next label") : t("Scan first label")} />
          <form onSubmit={(e) => { e.preventDefault(); add(manual); setManual(""); }} className="flex gap-2">
            <Input aria-label={t("Tracking number")} value={manual} onChange={(e) => setManual(e.target.value)} placeholder={t("Or type tracking number")} className="h-11 min-w-0 flex-1 font-mono uppercase placeholder:font-sans placeholder:normal-case" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="done" />
            <Button type="submit" disabled={!manual.trim()}>{t("Add")}</Button>
          </form>
          <p className="text-[13px] text-muted">{t("The camera stops after each read so you can check the label before scanning the next one. A USB or Bluetooth scanner works in the box above.")}</p>
        </Card>
      </section>

      <section aria-labelledby="batch-list-h">
        <div className="flex items-baseline justify-between gap-3 px-1 pb-1.5">
          <h2 id="batch-list-h" className="text-[15px] font-semibold text-ink">{t("This batch")} <span className="font-normal tabular-nums text-muted">{codes.length}</span></h2>
          {codes.length > 0 && stage.kind !== "review" && <button type="button" onClick={() => { if (window.confirm(t("Remove all {n} scanned labels?", { n: codes.length }))) { setCodes([]); setStage({ kind: "scanning" }); } }} className="min-h-11 px-1 text-[15px] text-danger">{t("Clear")}</button>}
        </div>
        <Card>
          {stage.kind === "review" ? (
            <div className="space-y-3 p-4" aria-live="polite">
              <p className="text-[15px] font-semibold">{t("Ready to register {n} parcels", { n: toSave })}</p>
              <p className="text-[13px] text-muted">{t("{courier} · size {size}. They'll go to Exceptions to be matched to students — no one is emailed yet.", { courier, size })}</p>
              {skipped.length > 0 && (
                <div className="rounded-xl bg-warning-bg p-3 text-[13px]">
                  <p className="font-semibold text-warning">{t("{n} will be skipped", { n: skipped.length })}</p>
                  <ul className="mt-1 space-y-0.5">{skipped.slice(0, 20).map((r) => <li key={r.line} className="[overflow-wrap:anywhere]"><span className="font-mono">{r.trackingNumber || "—"}</span> · {r.outcome === "duplicate" ? t("already registered") : t(r.reason ?? "invalid")}</li>)}</ul>
                </div>
              )}
              <Button className="w-full" size="lg" disabled={busy || toSave === 0 || !online} onClick={() => void commit()}>
                <CheckCircleIcon className="size-5" aria-hidden /> {busy ? t("Registering…") : !online ? t("Offline — can't save") : t("Register {n} parcels", { n: toSave })}
              </Button>
              <button type="button" disabled={busy} onClick={() => setStage({ kind: "scanning" })} className="min-h-11 w-full text-[15px] text-brand-2">{t("Back to scanning")}</button>
            </div>
          ) : (
            <>
              <ul className="max-h-[22rem] divide-y divide-line overflow-auto" aria-live="polite" aria-label={t("Scanned labels")}>
                {codes.length ? codes.map((code) => (
                  <li key={code} className="flex min-h-12 items-center gap-3 pl-4 pr-1">
                    <BarcodeIcon className="size-4 shrink-0 text-brand-2" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-mono text-[15px]">{code}</span>
                    <button type="button" aria-label={t("Remove {code}", { code })} onClick={() => { setCodes((items) => items.filter((item) => item !== code)); setStage({ kind: "scanning" }); }} className="grid size-11 place-items-center rounded-full text-muted hover:text-danger"><TrashIcon className="size-4" aria-hidden /></button>
                  </li>
                )) : <li className="px-4 py-8 text-center text-sm text-muted">{t("No labels scanned yet.")}</li>}
              </ul>
              <div className="border-t border-line p-4">
                <Button className="w-full" size="lg" disabled={!codes.length || busy || !online} onClick={() => void review()}>
                  {busy ? t("Checking…") : !online ? t("Offline — can't save") : t("Review {n} parcels", { n: codes.length })}
                </Button>
                <p className="mt-2 text-[13px] text-muted">{t("Nothing is saved until you confirm. Recipients and shelves are set from Exceptions afterwards.")}</p>
              </div>
            </>
          )}
        </Card>
      </section>
    </div>
    <p className="mt-6 px-1 text-[13px] text-muted"><a className="font-medium text-brand-2" href={`${base}/import`}>{t("Need a courier manifest?")}</a> {t("Use CSV import for batches that already include student IDs and notes.")}</p>
  </>;
}
