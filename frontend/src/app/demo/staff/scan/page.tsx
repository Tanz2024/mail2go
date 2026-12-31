"use client";

import { tk } from "@/lib/staff/i18n";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CheckCircleIcon, DeviceMobileIcon, IdentificationCardIcon, PackageIcon, ShieldWarningIcon, UsersIcon, XCircleIcon } from "@phosphor-icons/react";
import type { IdentityMethod } from "@/lib/types";
import type { PickupVerification } from "@/lib/domain/engine";
import { codeFromScan } from "@/lib/domain/engine";
import { shortLocation } from "@/lib/domain/format";
import { useData, useViewer } from "@/lib/demo/hooks";
import { services } from "@/lib/services";
import { buzz, useOnline, useTyping } from "@/lib/staff/device";
import { PageHeader } from "@/components/staff/staff-nav";
import { CameraScanner } from "@/components/staff/camera-scanner";
import { StatusBadge } from "@/components/parcel/status-badge";
import { Alert, DemoBadge } from "@/components/ui/alert";
import { NoQrHandover } from "@/components/staff/no-qr-handover";
import { useT } from "@/components/staff/staff-language";
import { Checkbox, Field, Input } from "@/components/ui/form";
import { toast } from "@/components/demo/toast";
import { cn } from "@/lib/cn";

type Stage =
  | { kind: "scan" }
  | { kind: "checking"; code: string }
  | { kind: "verified"; v: PickupVerification }
  | { kind: "error"; code: string; message: string; already: boolean }
  | { kind: "done"; tracking: string; shelf: string; name: string; at: string; by: string };

const primaryBtn = "flex h-12 w-full items-center justify-center gap-2 rounded-lg text-[16px] font-semibold disabled:opacity-50 motion-safe:active:scale-[0.99]";

/** Pickup calls go straight to the server and are never queued: a stalled request ends in a clear, fail-closed message. */
const VERIFY_TIMEOUT_MS = 15_000;
const CONFIRM_TIMEOUT_MS = 20_000;
const TIMED_OUT = Symbol("timed out");
function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  return Promise.race([promise, new Promise<typeof TIMED_OUT>((resolve) => window.setTimeout(() => resolve(TIMED_OUT), ms))]);
}

function pickupError(code: string, fallback: string, t: (value: string) => string) {
  switch (code) {
    case "CREDENTIAL_UNKNOWN": return t("We couldn't verify this QR code. Ask the student to open their latest pickup QR in Mail2Go.");
    case "CREDENTIAL_EXPIRED": return t("This pickup QR has expired. Ask the student to refresh their QR before continuing.");
    case "CREDENTIAL_REVOKED": return t("This pickup QR is no longer valid. Check that the parcel is still ready for collection.");
    case "ALREADY_COLLECTED": return t("This parcel has already been handed over. Do not release it again.");
    default: return t(fallback);
  }
}

export default function PickupPage() {
  const searchParams = useSearchParams();
  const parcelId = searchParams.get("parcelId");
  const data = useData();
  const live = !!useViewer();
  const online = useOnline();
  const typing = useTyping();
  const { t, location, when } = useT();
  const [stage, setStage] = useState<Stage>({ kind: "scan" });
  const [manual, setManual] = useState("");
  const [identity, setIdentity] = useState(false);
  const [method, setMethod] = useState<IdentityMethod>("student_id_card");
  const [proxyRef, setProxyRef] = useState("");
  const [idLast4, setIdLast4] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanKey, setScanKey] = useState(0);
  const lastScan = useRef<{ code: string; at: number } | null>(null);
  // Each scan gets a number; a late answer for an abandoned scan is ignored.
  const scanSeq = useRef(0);
  const resultHeading = useRef<HTMLElement | null>(null);
  const focusTarget = (el: HTMLElement | null) => { resultHeading.current = el; };

  const verify = useCallback(async (raw: string) => {
    const code = codeFromScan(raw);
    // Ignore the same code presented twice in quick succession.
    if (lastScan.current && lastScan.current.code === code && Date.now() - lastScan.current.at < 3000) return;
    lastScan.current = { code, at: Date.now() };
    setErr(null);
    setIdentity(false);
    setMethod("student_id_card");
    setProxyRef("");
    setIdLast4("");
    const seq = ++scanSeq.current;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setStage({ kind: "error", code, message: t("You're offline. A pickup QR can only be checked online — reconnect, then scan again."), already: false });
      return;
    }
    setStage({ kind: "checking", code });
    const res = await withDeadline(services.pickup.verify(raw), VERIFY_TIMEOUT_MS);
    if (seq !== scanSeq.current) return;
    if (res === TIMED_OUT) {
      lastScan.current = null;
      setStage({ kind: "error", code, message: t("No response from Mail2Go. Check the connection, then scan again."), already: false });
      return;
    }
    if (res.ok) {
      buzz();
      setStage({ kind: "verified", v: res.value });
    } else setStage({ kind: "error", code, message: pickupError(res.error.code, res.error.message, t), already: res.error.code === "ALREADY_COLLECTED" });
  }, [t]);

  // Move focus to each result so screen-reader and keyboard users land on what changed.
  useEffect(() => {
    if (stage.kind === "verified" || stage.kind === "error" || stage.kind === "done") resultHeading.current?.focus();
  }, [stage.kind]);

  const next = () => {
    scanSeq.current++;
    setManual("");
    setErr(null);
    lastScan.current = null;
    setStage({ kind: "scan" });
    setScanKey((k) => k + 1);
    window.scrollTo({ top: 0 });
  };

  const finish = (v: PickupVerification, record: { storageLocationLabel: string; proxyName?: string | null; collectedAt: string; staffId: string }) => {
    buzz(80);
    toast({ tone: "success", title: t("Parcel collected"), body: v.parcel.trackingNumber });
    setStage({ kind: "done", tracking: v.parcel.trackingNumber, shelf: record.storageLocationLabel, name: record.proxyName ?? v.student.name, at: record.collectedAt, by: data.staff.find((x) => x.id === record.staffId)?.name ?? data.staff[0]?.name ?? "" });
  };

  const confirm = async (v: PickupVerification) => {
    if (busy) return;
    if (!online) return setErr(t("You're offline. Don't hand the parcel over yet — confirm once the connection returns."));
    setBusy(true);
    setErr(null);
    const request = services.pickup.confirmHandover({ code: v.credential.code, identityConfirmed: identity, identityMethod: method, proxyName: method === "authorized_proxy" ? (v.proxy?.name ?? "") : undefined, proxyAuthorizationRef: method === "authorized_proxy" ? proxyRef : undefined, idLast4: method !== "authorized_proxy" && idLast4 ? idLast4 : undefined });
    const seq = scanSeq.current;
    const res = await withDeadline(request, CONFIRM_TIMEOUT_MS);
    setBusy(false);
    if (res === TIMED_OUT) {
      setErr(t("No confirmation from Mail2Go yet. Don't hand the parcel over. Check the connection and scan the student's QR again — if it says the parcel was already handed over, the handover was recorded."));
      // If the server answers late, show the true outcome (only while this pickup is still on screen).
      void request.then((late) => { if (late.ok && seq === scanSeq.current) { setErr(null); finish(v, late.value.record); } });
      return;
    }
    if (!res.ok) return setErr(res.error.message);
    finish(v, res.value.record);
  };

  // Demo only: replay stored codes (staff never receive codes from the live API).
  const demoCodes = live
    ? []
    : data.credentials
        .filter((c) => !c.redeemedAt && !c.revokedAt)
        .map((c) => ({ c, p: data.parcels.find((p) => p.id === c.parcelId), s: data.students.find((s) => s.id === c.studentId) }))
        .filter((x) => x.p?.status === "ready" && x.s);

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader title={t("Pickup")} subtitle={t("Scan the student's QR, fetch the parcel, check ID, then confirm.")} />
      {parcelId && (
        <Link href={`${live ? "/staff" : "/demo/staff"}/parcels?id=${encodeURIComponent(parcelId)}`} className="mb-4 inline-flex min-h-11 items-center text-sm font-semibold text-brand-2 hover:underline">
          {t("Back to parcel details")}
        </Link>
      )}

      {(stage.kind === "scan" || stage.kind === "checking") && (
        <div className="space-y-4">
          <div className="flex items-baseline justify-between gap-2" aria-label={t("Pickup step 1 of 3")}>
            <span className="text-[13px] text-muted">{t("Step {n} of 3", { n: 1 })}</span>
            <span className="order-first text-[17px] font-semibold text-ink">{t("Scan pickup QR")}</span>
          </div>
          <CameraScanner key={scanKey} kind="qr" onScan={verify} onManualEntry={() => document.getElementById("manual")?.focus()} autoStart startOnMount startLabel={t("Scan pickup QR")} />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (manual.trim()) void verify(manual);
            }}
            className="space-y-1.5 rounded-xl bg-surface p-3"
          >
            <label htmlFor="manual" className="text-sm font-medium">{t("Or enter the pickup code")}</label>
            <div className="flex gap-2">
              <Input id="manual" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="UM-XXXX-XXXX" className="h-12 min-w-0 flex-1 font-mono text-[17px] uppercase" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="go" />
              <button type="submit" disabled={!manual.trim() || stage.kind === "checking"} className="h-12 shrink-0 rounded-lg bg-ink px-4 text-[15px] font-semibold text-surface disabled:opacity-40">
                {stage.kind === "checking" ? t("Checking…") : t("Verify")}
              </button>
            </div>
            <p className="text-xs text-muted">{t("Shown under the student's QR. Dashes are optional. A USB or Bluetooth scanner can type here without opening the camera.")}</p>
          </form>
          {live && <NoQrHandover />}
          {demoCodes.length > 0 && (
            <details className="rounded-lg border border-dashed border-line p-3 text-sm">
              <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-medium">{t("Simulate a student at the counter")} <DemoBadge /></summary>
              <ul className="mt-2 divide-y divide-line">
                {demoCodes.map(({ c, p, s }) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => verify(c.code)} className="flex min-h-12 w-full items-center justify-between gap-3 text-left">
                      <span className="min-w-0 truncate"><span className="font-medium">{s!.preferredName}</span> <span className="font-mono text-muted">{p!.trackingNumber}</span></span>
                      <span className="shrink-0 font-mono text-xs text-brand-2">{c.code}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {stage.kind === "error" && (
        <section role="alert" className="border-y border-line py-6 text-center">
          {stage.already ? <ShieldWarningIcon className="mx-auto size-10 text-brand" weight="fill" aria-hidden /> : <XCircleIcon className="mx-auto size-10 text-brand" weight="fill" aria-hidden />}
          <h2 ref={focusTarget} tabIndex={-1} className="mt-2 text-lg font-semibold outline-none">{t(stage.message)}</h2>
          <p className="mt-1 font-mono text-sm text-muted [overflow-wrap:anywhere]">{stage.code}</p>
          <p className="mt-3 text-sm font-medium">{t("Do not hand over any parcel for this code.")}</p>
          <button type="button" onClick={next} className={cn(primaryBtn, "mt-5 bg-ink text-surface")}>{t("Scan again")}</button>
        </section>
      )}

      {stage.kind === "verified" && (
        <section aria-labelledby="verified-h" className="space-y-5">
          <div className="flex items-baseline justify-between gap-2" aria-label={t("Pickup step 2 of 3")}>
            <span className="text-[13px] text-muted">{t("Step {n} of 3", { n: 2 })}</span>
            <span className="order-first text-[17px] font-semibold text-ink">{t("Verify details and check ID")}</span>
          </div>
          <p id="verified-h" ref={focusTarget} tabIndex={-1} className="flex items-center gap-2 text-sm font-semibold text-brand outline-none">
            <CheckCircleIcon className="size-5" weight="fill" aria-hidden /> {t("Valid pickup code")}
          </p>

          <div className="rounded-lg bg-[#2e2536] p-4 text-white">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-white/65">{t("Fetch from shelf")}</p>
            <p className="mt-1 font-mono text-[44px] font-semibold leading-none tracking-tight" data-testid="pickup-shelf">{stage.v.location ? shortLocation(stage.v.location) : "—"}</p>
            <p className="mt-1.5 text-sm text-white/75">{stage.v.location ? location(stage.v.location) : t("No shelf recorded — check Exceptions")}</p>
          </div>

          <dl className="divide-y divide-line border-y border-line text-[15px]">
            <div className="flex items-start justify-between gap-4 py-2.5"><dt className="text-muted">{t("Student")}</dt><dd className="text-right font-semibold [overflow-wrap:anywhere]">{stage.v.student.name}</dd></div>
            <div className="flex justify-between gap-4 py-2.5"><dt className="text-muted">{t("Student ID")}</dt><dd className="font-mono font-semibold">{stage.v.student.studentNumber}</dd></div>
            <div className="flex items-start justify-between gap-4 py-2.5"><dt className="text-muted">{t("Tracking")}</dt><dd className="text-right font-mono font-semibold [overflow-wrap:anywhere]">{stage.v.parcel.trackingNumber}</dd></div>
            <div className="flex items-center justify-between gap-4 py-2.5"><dt className="text-muted">{t("Parcel")}</dt><dd className="flex items-center gap-2 text-right"><span className="text-sm">{stage.v.parcel.courier} · {stage.v.parcel.size}</span><StatusBadge status={stage.v.parcel.status} /></dd></div>
          </dl>

          <fieldset>
            <legend className="mb-2 text-sm font-semibold">{t("Who is collecting?")}</legend>
            <div className="grid grid-cols-2 gap-2">
              {([["student_id_card", tk("The student"), IdentificationCardIcon], ["authorized_proxy", tk("Someone else"), UsersIcon]] as const).map(([k, label, Icon]) => {
                const on = k === "authorized_proxy" ? method === k : method !== "authorized_proxy";
                return (
                  <button key={k} type="button" aria-pressed={on} onClick={() => { setMethod(k); setIdentity(false); }} className={cn("flex min-h-12 items-center justify-center gap-2 rounded-lg border px-2 text-sm font-medium", on ? "border-brand-2 bg-brand-2/[0.06] text-brand-2" : "border-line")}>
                    <Icon className="size-5" aria-hidden /> {t(label)}
                  </button>
                );
              })}
            </div>
            {method !== "authorized_proxy" && (
              <div className="mt-3 space-y-3">
                <div role="radiogroup" aria-label={t("ID shown")} className="grid grid-cols-2 gap-2">
                  {([["student_id_card", tk("Physical student ID"), IdentificationCardIcon], ["mobile_student_id", tk("Mobile student ID"), DeviceMobileIcon]] as const).map(([k, label, Icon]) => (
                    <button key={k} type="button" role="radio" aria-checked={method === k} onClick={() => { setMethod(k); setIdentity(false); }} className={cn("flex min-h-11 items-center justify-center gap-2 rounded-lg border px-2 text-[13px] font-medium", method === k ? "border-brand-2 text-brand-2" : "border-line text-muted")}>
                      <Icon className="size-4" aria-hidden /> {t(label)}
                    </button>
                  ))}
                </div>
                <Field label={t("Last 4 digits of the student ID (optional)")} htmlFor="id-last4" hint={t("Compared with the record, never stored. Some centres require it.")}>
                  <Input id="id-last4" value={idLast4} onChange={(e) => setIdLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} className="h-12 w-32 font-mono" inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" enterKeyHint="done" />
                </Field>
              </div>
            )}
            {method === "authorized_proxy" && (stage.v.proxy ? (
              <div className="mt-3 space-y-3">
                <div className="rounded-lg border border-line bg-surface p-3 text-sm">
                  <p className="text-muted">{t("Approved collector")}</p>
                  <p className="text-[15px] font-semibold [overflow-wrap:anywhere]" data-testid="approved-collector">{stage.v.proxy.name}</p>
                  <p className="text-xs text-muted">{t("Valid until")} {when(stage.v.proxy.expiresAt)}</p>
                </div>
                <Field label={t("Approval code")} htmlFor="proxy-reference" hint={t("Ask the collector for the approval code the student shared with them.")}>
                  <Input id="proxy-reference" value={proxyRef} onChange={(e) => setProxyRef(e.target.value)} className="h-12 font-mono uppercase" autoComplete="off" autoCapitalize="characters" spellCheck={false} enterKeyHint="done" />
                </Field>
              </div>
            ) : (
              <Alert tone="warning" className="mt-3">{t("No approved collection permission for this parcel. Only the student can collect it.")}</Alert>
            ))}
          </fieldset>

          <Checkbox
            id="identity"
            checked={identity}
            onChange={setIdentity}
            label={method === "student_id_card" ? t("I checked the student ID card matches") : method === "mobile_student_id" ? t("I checked the mobile student ID matches") : t("I checked the collector's photo ID matches")}
            description={method !== "authorized_proxy" || !stage.v.proxy ? `${stage.v.student.name} · ${stage.v.student.studentNumber}` : `${stage.v.proxy.name} · ${t("For")} ${stage.v.student.name}`}
          />

          {err && <Alert tone="danger" live>{err}</Alert>}

          <div className={cn("sticky z-20 -mx-4 space-y-2 border-t border-line bg-surface/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-lg sm:border lg:bottom-4", typing ? "bottom-0" : "bottom-[calc(57px+env(safe-area-inset-bottom))]")}>
            <button type="button" disabled={!identity || (method === "authorized_proxy" && (!stage.v.proxy || !proxyRef.trim())) || busy || !online} onClick={() => confirm(stage.v)} className={cn(primaryBtn, "bg-success text-white")}>
              {busy ? <span aria-hidden className="size-5 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin" /> : <PackageIcon className="size-5" aria-hidden />} {busy ? t("Confirming…") : !online ? t("Offline — can't confirm") : t("Confirm handover")}
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={next} className="h-11 flex-1 rounded-lg border border-line text-sm font-medium">{t("Cancel")}</button>
              <button
                type="button"
                disabled={busy || !online}
                onClick={async () => {
                  const res = await services.parcels.placeOnHold(stage.v.parcel.id, "missing_on_shelf", "Not found at counter pickup");
                  if (!res.ok) return setErr(res.error.message);
                  toast({ tone: "error", title: t("Placed on hold"), body: t("The student's QR is paused and they've been told not to visit yet.") });
                  next();
                }}
                className="h-11 flex-1 rounded-lg border border-danger/25 text-sm font-medium text-brand disabled:opacity-50"
              >
                {t("Not on shelf")}
              </button>
            </div>
          </div>
        </section>
      )}

      {stage.kind === "done" && (
        <section role="status" className="border-y border-line py-6 text-center">
          <CheckCircleIcon className="mx-auto size-12 text-brand" weight="fill" aria-hidden />
          <h2 ref={focusTarget} tabIndex={-1} className="mt-2 text-xl font-semibold outline-none">{t("Handover complete")}</h2>
          <p className="mt-1 text-[15px] text-muted [overflow-wrap:anywhere]">
            <span className="font-mono text-ink">{stage.tracking}</span> {t("collected by")} {stage.name}. {t("Shelf")} <span className="font-mono text-ink">{stage.shelf}</span> {t("is now free.")}
          </p>
          <p className="mt-2 text-xs text-muted">
            {t("Recorded")} {when(stage.at)} · {t("Handed over by")} {stage.by}
          </p>
          <button type="button" onClick={next} className={cn(primaryBtn, "mt-5 bg-brand-2 text-white")}>{t("Scan next student")}</button>
        </section>
      )}
    </div>
  );
}
