"use client";

import { courierChoices, terms } from "@/lib/organization";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CaretDownIcon, CaretUpIcon, CheckCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { type Courier, type ParcelSize, type Student } from "@/lib/types";
import { findByTracking } from "@/lib/domain/engine";
import { normaliseTracking, shortLocation, SIZE_LABEL, STATUS_LABEL } from "@/lib/domain/format";
import { useData, useViewer } from "@/lib/demo/hooks";
import { services } from "@/lib/services";
import { refreshNow } from "@/lib/services/live-sync";
import { guessCourier } from "@/lib/staff/courier";
import { buzz, useOnline, useTyping } from "@/lib/staff/device";
import { parcelHref, useStaffHref } from "@/lib/staff/routes";
import { PageHeader } from "@/components/staff/staff-nav";
import { CameraScanner } from "@/components/staff/camera-scanner";
import { labelCourier } from "@/lib/staff/label-courier";
import { LabelOcr } from "@/components/staff/label-ocr";
import { ShelfPicker } from "@/components/staff/shelf-picker";
import { StudentPicker } from "@/components/staff/student-picker";
import { EMPTY_EVIDENCE, evidenceComplete, evidencePayload, RecipientEvidencePicker, type RecipientEvidenceValue } from "@/components/staff/recipient-evidence";
import { resolveRecipient, sendNameConfirmation, type RecipientMatch } from "@/lib/services/delivery-client";
import { classifyIdentifier, localMatch } from "@/lib/staff/recipient-match";
import { Alert } from "@/components/ui/alert";
import { useT } from "@/components/staff/staff-language";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { cn } from "@/lib/cn";

type Outcome = "verified" | "likely" | "exception";
type Last = { parcelId: string; tracking: string; shelf: string | null; outcome: Outcome; name: string | null };
/** A lookup result for one exact set of inputs (so a stale result is never used to save). */
type Lookup = { key: string; match: RecipientMatch; confirmationEmail?: boolean } | { key: string; failed: true };

const sectionTitle = "px-1 pb-1.5 text-[15px] font-semibold text-ink";
const card = "space-y-4 rounded-xl bg-surface p-4 sm:p-5";

export default function RegisterPage() {
  const data = useData();
  const href = useStaffHref();
  const live = !!useViewer();
  const online = useOnline();
  const typing = useTyping();
  const staffCentre = data.staff[0]?.collectionCentreId ?? data.centres[0]?.id;
  const { t } = useT();

  const [tracking, setTracking] = useState("");
  const [scanned, setScanned] = useState(false);
  const [courier, setCourier] = useState<Courier | null>(null);
  const [courierTouched, setCourierTouched] = useState(false);
  const [size, setSize] = useState<ParcelSize>("M");
  const [student, setStudent] = useState<Student | null>(null);
  const [evidence, setEvidence] = useState<RecipientEvidenceValue>(EMPTY_EVIDENCE);
  const [labelName, setLabelName] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [manual, setManual] = useState(false);
  const [last, setLast] = useState<Last | null>(null);
  const [counts, setCounts] = useState({ verified: 0, likely: 0, exception: 0 });
  const [usedCamera, setUsedCamera] = useState(false);
  const [centreId] = useState(staffCentre);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scanKey, setScanKey] = useState(0);
  const [scanNow, setScanNow] = useState(false);
  const trackingRef = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);

  const normalized = normaliseTracking(tracking);
  const duplicate = useMemo(() => (normalized.length >= 6 ? findByTracking(data, normalized) : undefined), [data, normalized]);
  const detected = guessCourier(normalized);
  const trackingError = submitted && normalized.length < 6 ? t("Scan or type the tracking number (at least 6 characters).") : undefined;
  const courierError = submitted && !courier ? t("Choose the courier shown on the parcel.") : undefined;
  const recipientError = submitted && manual && !student ? t("Choose the student, or close “Search manually” to save by the label.") : undefined;
  const evidenceError = submitted && manual && student && !evidenceComplete(evidence) ? t("Choose how you verified the recipient, or close “Search manually”.") : undefined;
  // Matching runs on what is printed on the label (not the courier barcode): server-side priority in live
  // mode (reference, student ID, email, then name); the demo mirrors it locally. Staff still press Save.
  const lookupKey = `${labelName.trim()}\u0000${identifier.trim()}`;
  const runLookup = useCallback(async (key: string, name: string, id: string): Promise<Lookup> => {
    if (!live) return { key, match: localMatch(data.students, name, id) };
    const r = await resolveRecipient({ labelName: name || undefined, ...classifyIdentifier(id) });
    return r.ok ? { key, match: r.value.match, confirmationEmail: r.value.confirmationEmail } : { key, failed: true };
  }, [live, data.students]);
  useEffect(() => {
    if (labelName.trim().length < 2 && !identifier.trim()) return;
    let cancelled = false;
    const timer = window.setTimeout(() => { void runLookup(lookupKey, labelName.trim(), identifier.trim()).then((l) => { if (!cancelled) setLookup(l); }); }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [lookupKey, labelName, identifier, runLookup]);
  const current = lookup && lookup.key === lookupKey ? lookup : null;
  const match = current && "match" in current ? current.match : null;
  const outcome: Outcome = match?.status === "verified" ? "verified" : match?.status === "likely" ? "likely" : "exception";

  const labelError = submitted && !manual && labelName.trim().length < 2 && !identifier.trim() ? t("Enter the name printed on the label.") : undefined;

  const setTrackingValue = (value: string) => {
    setTracking(value);
    const guess = guessCourier(value);
    if (guess && !courierTouched) setCourier(guess);
  };

  const onLabelRead = (fields: { name?: string; studentId?: string; email?: string; reference?: string; tracking?: string; courier?: string }) => {
    if (fields.tracking && !tracking) setTrackingValue(fields.tracking);
    if (fields.courier && !courierTouched) setCourier(labelCourier(fields.courier));
    if (fields.name && !labelName.trim()) setLabelName(fields.name);
    if (!identifier.trim()) setIdentifier(fields.reference ?? fields.studentId ?? fields.email ?? "");
  };

  const onScan = useCallback((value: string) => {
    setTrackingValue(normaliseTracking(value));
    setScanned(true);
    setUsedCamera(true);
    // The recipient is read from the label, not the barcode: go straight to the name field.
    window.setTimeout(() => document.getElementById("label")?.focus(), 0);
    setScanNow(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courierTouched]);

  /** Clears the parcel and its recipient; keeps the centre, courier and size for the next parcel of the batch. */
  const startNext = (openCamera: boolean) => {
    // Fresh shelf occupancy for the next suggestion (the slot just used is no longer free).
    if (live) void refreshNow();
    setTracking("");
    setIdentifier("");
    setLookup(null);
    setScanned(false);
    setStudent(null);
    setManual(false);
    setEvidence(EMPTY_EVIDENCE);
    setLabelName("");
    setLocationId(null);
    setNotes("");
    setNoteOpen(false);
    setError(null);
    setSubmitted(false);
    setCourierTouched(false);
    setScanNow(openCamera);
    setScanKey((k) => k + 1);
    window.scrollTo({ top: 0 });
    if (!openCamera) window.setTimeout(() => trackingRef.current?.focus(), 0);
  };

  // Desktop counters with a USB scanner: "/" jumps to the tracking field from anywhere on the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      e.preventDefault();
      trackingRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // GOV.UK error-summary pattern: list every problem at the top, linked to its field, and move focus there.
  const problems = [
    trackingError && { id: "tracking", text: trackingError },
    courierError && { id: "courier", text: courierError },
    recipientError && { id: "student", text: recipientError },
    labelError && { id: "label", text: labelError },
  ].filter(Boolean) as { id: string; text: string }[];
  useEffect(() => {
    if (attempt && problems.length) summaryRef.current?.focus();
    // Only when the officer presses Register.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const submit = async (e: React.FormEvent, force?: "exception", sendEmail = false) => {
    e.preventDefault();
    if (busy) return;
    setSubmitted(true);
    setAttempt((n) => n + 1);
    setError(null);
    const name = labelName.trim(), id = identifier.trim();
    if (duplicate || normalized.length < 6 || !courier) return;
    if (manual ? (!student || !evidenceComplete(evidence)) : (name.length < 2 && !id)) return;
    if (!online) return setError(t("You're offline. The parcel hasn't been saved — try again when the connection returns."));
    setBusy(true);
    // Never save on a stale or missing lookup: re-run it for exactly what is on screen.
    let m = match;
    if (!manual && !force && !m) {
      const l = await runLookup(lookupKey, name, id);
      setLookup(l);
      if (!("match" in l)) { setBusy(false); return setError(t("The recipient lookup didn't respond, so nothing was saved. Check the connection and try again, or save to Exceptions.")); }
      m = l.match;
    }
    const kind: Outcome = manual ? "verified" : force ? "exception" : m?.status === "verified" ? "verified" : m?.status === "likely" ? "likely" : "exception";
    const recipientId = manual ? student!.id : kind === "verified" ? m!.student!.id : null;
    const res = await services.parcels.register({
      trackingNumber: normalized,
      courier,
      size,
      studentId: recipientId,
      recipientEvidence: manual ? evidencePayload(evidence, name) : kind === "verified" ? { ...m!.evidence!, ...(name ? { labelName: name } : {}) } : undefined,
      ...(kind === "likely" && live ? { suggestedCandidateId: m!.student!.id } : {}),
      labelName: name || (manual ? student!.name : m?.student?.name) || id,
      collectionCentreId: centreId,
      storageLocationId: locationId,
      notes: notes.trim() || undefined,
    });
    setBusy(false);
    if (!res.ok) {
      if (res.error.code === "LOCATION_UNAVAILABLE" && live) void refreshNow();
      setError(res.error.code === "LOCATION_UNAVAILABLE" ? `${res.error.message} ${t("The shelf list has been refreshed — check the suggestion and save again.")}` : res.error.message);
      return;
    }
    if (sendEmail && kind === "likely" && live && m?.student) {
      const invitation = await sendNameConfirmation(res.value.parcel.id, m.student.id);
      if (!invitation.ok) {
        setError(invitation.error.message);
        setBusy(false);
        return;
      }
    }
    buzz(kind === "verified" ? 60 : 30);
    const loc = data.locations.find((l) => l.id === locationId);
    setLast({ parcelId: res.value.parcel.id, tracking: res.value.parcel.trackingNumber, shelf: loc ? shortLocation(loc) : null, outcome: kind, name: manual ? student!.name : m?.student?.name ?? (name || null) });
    setCounts((c) => ({ ...c, [kind]: c[kind] + 1 }));
    // Sending a verification request is a deliberate staff action, not a
    // request to reopen the camera. Keep the next parcel form ready without
    // surprising the operator with a new camera permission/preview.
    startNext(sendEmail ? false : usedCamera);
  };

  const primary = outcome === "verified" || manual
    ? t("Register & Notify")
    : outcome === "likely"
      ? t("Hold parcel")
      : t("Save & scan next");

  return (
    <>
      <PageHeader title={t("Add parcel")} subtitle={t("The student isn't asked to visit until you mark it ready.")} />
      <form onSubmit={(e) => void submit(e)} noValidate className="mx-auto max-w-xl space-y-6 pb-24 lg:pb-0">
        {(last || counts.verified + counts.likely + counts.exception > 0) && <BatchStrip last={last} counts={counts} />}
        {problems.length > 0 && (
          <div ref={summaryRef} tabIndex={-1} role="alert" aria-labelledby="reg-problem" className="rounded-lg border-2 border-danger bg-surface p-3 outline-none focus-visible:ring-2 focus-visible:ring-danger/40">
            <h2 id="reg-problem" className="font-semibold">{t("There is a problem")}</h2>
            <ul className="mt-1 space-y-1 text-sm">
              {problems.map((p) => (
                <li key={p.id}><a href={`#${p.id}`} className="font-medium text-brand underline underline-offset-2">{p.text}</a></li>
              ))}
            </ul>
          </div>
        )}
        {/* A — tracking number */}
        <section aria-labelledby="reg-tracking">
          <h2 id="reg-tracking" className={sectionTitle}>{t("Parcel")}</h2>
          <div className={card}>
          <CameraScanner key={scanKey} kind="barcode" onScan={onScan} startOnMount={scanNow} autoStart={false} startLabel={t("Scan barcode")} />
          <LabelOcr onRead={onLabelRead} />
          <Field label={t("Tracking number")} htmlFor="tracking" error={trackingError}>
            <Input
              ref={trackingRef}
              id="tracking"
              value={tracking}
              onChange={(e) => {
                setTrackingValue(e.target.value);
                setScanned(false);
              }}
              // USB/Bluetooth scanners type the barcode then press Enter: move on instead of submitting.
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setScanned(normalized.length >= 6); document.getElementById("label")?.focus(); } }}
            placeholder={t("Or type it here")}
              className="h-12 font-mono text-[17px] uppercase placeholder:font-sans placeholder:normal-case placeholder:text-[16px]"
              aria-invalid={!!trackingError || !!duplicate}
              aria-describedby={duplicate ? "dup-warning" : scanned ? "scan-ok" : "tracking-scanner-help"}
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
            />
          </Field>
          <p id="tracking-scanner-help" className="text-xs text-muted">
            {t("Using a USB or Bluetooth scanner? Focus this field first and configure the scanner to send Enter after each scan.")}
          </p>
          {scanned && !duplicate && (
            <p id="scan-ok" role="status" className="flex items-center gap-1.5 text-sm font-medium text-brand">
              <CheckCircleIcon className="size-4" weight="fill" aria-hidden /> {t("Scanned {code}", { code: normalized })}
            </p>
          )}
          {duplicate && (
            <div id="dup-warning" role="alert" className="flex gap-2.5 rounded-lg border border-danger/20 bg-danger-bg p-3 text-sm">
              <WarningIcon className="mt-0.5 size-5 shrink-0 text-brand" weight="fill" aria-hidden />
              <div className="min-w-0">
                <p className="font-semibold text-brand">{t("Already registered")}</p>
                <p className="text-ink/80 [overflow-wrap:anywhere]">
                  {t("{code} is already {status}.", { code: duplicate.trackingNumber, status: t(STATUS_LABEL[duplicate.status]).toLowerCase() })}{" "}
                  <Link href={parcelHref(href, duplicate.id)} className="font-semibold text-brand-2 underline">{t("Open record")}</Link>
                </p>
              </div>
            </div>
          )}
          <div className="grid gap-3 min-[360px]:grid-cols-[minmax(0,1fr)_auto]">
            <Field label={t("Courier")} htmlFor="courier" error={courierError} hint={detected && detected === courier && !courierTouched ? t("Detected from the tracking number — please confirm") : undefined}>
              <Select id="courier" value={courier ?? ""} onChange={(e) => { setCourier((e.target.value || null) as Courier | null); setCourierTouched(true); }} className="h-12" aria-invalid={!!courierError}>
                <option value="">{t("Choose courier")}</option>
                {courierChoices(courier).map((c) => <option key={c}>{c}</option>)}
              </Select>
            </Field>
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium">{t("Size")}</legend>
              <div className="grid h-14 grid-cols-3 gap-1 rounded-xl border border-line bg-surface p-1">
                {(["S", "M", "L"] as const).map((s) => (
                  <button key={s} type="button" aria-pressed={size === s} aria-label={t(SIZE_LABEL[s])} onClick={() => { setSize(s); setLocationId(null); }} className={cn("min-w-11 rounded-md text-[15px] font-semibold", size === s ? "bg-brand-2 text-white" : "text-muted hover:bg-bg")}>
                    {s}
                  </button>
                ))}
              </div>
            </fieldset>
          </div>
          </div>
        </section>

        {/* B — recipient: read from the label, matched automatically */}
        <section aria-labelledby="reg-recipient">
          <h2 id="reg-recipient" className={sectionTitle}>{t("Recipient")}</h2>
          <div className={card}>
          <Field label={t("Name on label")} htmlFor="label" error={labelError}>
            <Input id="label" value={labelName} onChange={(e) => setLabelName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); document.getElementById("label-id")?.focus(); } }} placeholder={t("As printed on the parcel")} aria-invalid={!!labelError} className="h-12" enterKeyHint="next" autoComplete="off" />
          </Field>
          <Field label={t("ID on label (optional)")} htmlFor="label-id">
            <Input id="label-id" value={identifier} onChange={(e) => setIdentifier(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} className="h-12 font-mono" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done" maxLength={200} />
          </Field>
          {!manual && current && <MatchCard lookup={current} />}
          {manual && (
            <div className="space-y-3 rounded-lg border border-line p-3">
              <Field label={t("Student")} htmlFor="student" error={recipientError}>
                <StudentPicker id="student" value={student} onChange={(s) => { setStudent(s); setLocationId(null); }} invalid={!!recipientError} />
              </Field>
              {student && <RecipientEvidencePicker id="recipient-evidence" value={evidence} onChange={setEvidence} error={evidenceError} />}
            </div>
          )}
          <button type="button" aria-expanded={manual} onClick={() => { setManual((v) => !v); setStudent(null); setEvidence(EMPTY_EVIDENCE); }} className="-mx-4 -mb-4 flex min-h-12 w-[calc(100%+2rem)] items-center justify-between border-t border-line px-4 text-left text-[15px] text-ink sm:-mx-5 sm:-mb-5 sm:w-[calc(100%+2.5rem)] sm:px-5">
            <span>{t("Search manually")}</span>
            <span className="inline-flex items-center gap-1 text-[13px] text-muted">
              {manual ? t("Close") : t("Optional")}
              {manual ? <CaretUpIcon className="size-4" aria-hidden /> : <CaretDownIcon className="size-4" aria-hidden />}
            </span>
          </button>
          </div>
        </section>

        {/* C — shelf */}
        <section aria-labelledby="reg-shelf">
          <div className="flex items-baseline justify-between gap-3 pr-1">
            <h2 id="reg-shelf" className={sectionTitle}>{t("Shelf")}</h2>
            <span className="truncate text-[13px] text-muted">{data.centres.find((c) => c.id === centreId)?.shortName ?? centreId}</span>
          </div>
          <div className={card}>
          <ShelfPicker key={`shelf-${scanKey}`} centreId={centreId} parcelSize={size} value={locationId} onChange={setLocationId} studentId={manual ? student?.id : outcome === "verified" ? match?.student?.id : undefined} />
          <div className="-mx-4 -mb-4 border-t border-line sm:-mx-5 sm:-mb-5">
            <button type="button" aria-expanded={noteOpen} onClick={() => setNoteOpen((open) => !open)} className="flex min-h-12 w-full items-center justify-between px-4 text-[15px] text-ink sm:px-5">
              <span>{t("Note")}</span>
              <span className="inline-flex items-center gap-1 text-[13px] text-muted">
                {noteOpen ? t("Hide") : notes ? t("Edit") : t("Optional")}
                {noteOpen ? <CaretUpIcon className="size-4" aria-hidden /> : <CaretDownIcon className="size-4" aria-hidden />}
              </span>
            </button>
            {noteOpen && <div className="px-4 pb-4 sm:px-5">
              <Textarea id="parcel-note" aria-label={t("Note")} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={280} placeholder={t("e.g. fragile, box dented")} />
            </div>}
          </div>
          </div>
        </section>

        {error && <Alert tone="danger" live title={t("Not saved")}>{error}</Alert>}

        {/* D — save: stays reachable above the tab bar (or keyboard) */}
        <div className={cn("sticky z-20 -mx-4 px-4 py-3 sm:mx-0 sm:px-0 lg:static lg:mx-0", typing ? "bottom-0" : "bottom-[calc(57px+env(safe-area-inset-bottom))]")}>
          <button type="submit" disabled={busy || !!duplicate || !online} className={cn("flex h-[52px] w-full items-center justify-center gap-2 rounded-xl px-3 text-[17px] font-semibold text-white shadow-lg disabled:opacity-50", !manual && outcome !== "verified" ? "bg-ink shadow-ink/20" : "bg-brand-2 shadow-brand-2/20")}>
            <span className="truncate">{busy ? t("Saving…") : !online ? t("Offline — can't save") : primary}</span>
          </button>
          {!manual && outcome === "likely" && match?.student && !(current && "match" in current && current.confirmationEmail === false) && !busy && <button type="button" onClick={(e) => { e.stopPropagation(); void submit(e, undefined, true); }} disabled={!!duplicate || !online} className="flex min-h-12 w-full items-center justify-center rounded-xl border border-brand-2 bg-surface px-3 py-2 text-center text-[15px] font-semibold leading-5 text-brand-2 transition hover:bg-bg disabled:opacity-50">{t("Send Verification Request")}</button>}
        </div>
      </form>
    </>
  );
}

const STATUS: Record<RecipientMatch["status"], { label: string; tone: string }> = {
  verified: { label: "Verified", tone: "bg-success-bg text-success border-success/25" },
  likely: { label: "Likely · verification pending", tone: "bg-warning-bg text-brand border-warning/30" },
  ambiguous: { label: terms("Several students"), tone: "bg-danger-bg text-brand border-danger/20" },
  conflict: { label: "Conflict", tone: "bg-danger-bg text-brand border-danger/20" },
  unknown: { label: "Unknown", tone: "bg-bg text-ink border-line" },
  none: { label: "Unknown", tone: "bg-bg text-ink border-line" },
};
const REASON: Record<RecipientMatch["reason"], string> = {
  reference_matched: terms("Mail2Go reference matches this student."),
  student_id_matched: terms("Student ID matches the directory."),
  email_matched: terms("University email matches the directory."),
  unique_name: terms("Only one student has this name. A name isn't proof: saved for verification, no one is notified."),
  multiple_names: terms("Several students have this name. Saved to Exceptions."),
  no_name_match: terms("No student at this campus has this name. Saved to Exceptions."),
  identifier_unknown: terms("The ID on the label isn't recognised at this campus. Saved to Exceptions."),
  identifier_ineligible: terms("This student's account isn't active here. Saved to Exceptions."),
  reference_retired: terms("This Mail2Go reference was replaced. Saved to Exceptions."),
  not_a_reference: terms("That isn't a valid Mail2Go reference (M2G-XXXXXXXX)."),
  name_conflict: "The ID belongs to a different name. Saved to Exceptions for investigation.",
  identifiers_disagree: terms("The IDs on the label point to different students. Saved to Exceptions."),
  no_details: "Enter the name or ID printed on the label.",
};

/** One compact result: who, how sure, why, and (via the Save button) one next action. */
function MatchCard({ lookup }: { lookup: Lookup }) {
  const { t } = useT();
  if (!("match" in lookup)) return <Alert tone="danger" live title={t("Lookup unavailable")}>{t("Nothing was matched. Try again, or save to Exceptions.")}</Alert>;
  const m = lookup.match;
  const st = STATUS[m.status] ?? STATUS.unknown;
  return (
    <div role="status" aria-live="polite" data-match={m.status} className="rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn("rounded-full border px-2.5 py-0.5 text-[13px] font-semibold", st.tone)}>{t(st.label)}</span>
        {m.student && <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{m.student.name}<span className="ml-1.5 font-mono text-[13px] font-normal text-muted">{m.student.studentNumber}</span></span>}
      </div>
      <p className="mt-1.5 text-[14px] leading-snug text-muted">{t(REASON[m.reason] ?? terms("No matching student was found."))}</p>
    </div>
  );
}

/** Running totals for this session and the parcel just saved, so staff can keep scanning. */
function BatchStrip({ last, counts }: { last: Last | null; counts: { verified: number; likely: number; exception: number } }) {
  const { t } = useT();
  const href = useStaffHref();
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap gap-x-3 gap-y-1 px-1 text-[13px] text-muted" aria-label={t("This session")}>
        <span><b className="text-ink">{counts.verified}</b> {t("registered")}</span>
        <span><b className="text-ink">{counts.likely}</b> {t("pending verification")}</span>
        <span><b className="text-ink">{counts.exception}</b> {t("exceptions")}</span>
      </p>
      {last && (
        <div role="status" aria-live="polite" className="flex items-center gap-2.5 rounded-xl bg-surface p-3">
          {last.outcome === "verified" ? <CheckCircleIcon className="size-6 shrink-0 text-success" weight="fill" aria-hidden /> : <WarningIcon className="size-6 shrink-0 text-warning" weight="fill" aria-hidden />}
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold">{last.outcome === "verified" ? t("Saved · {name}", { name: last.name ?? "" }) : last.outcome === "likely" ? t("Saved · pending verification") : t("Saved to Exceptions")}</p>
            <p className="truncate font-mono text-[13px] text-muted">{last.tracking}{last.shelf ? ` · ${last.shelf}` : ""}</p>
          </div>
          <Link href={parcelHref(href, last.parcelId)} className="shrink-0 px-2 py-2 text-[14px] font-semibold text-brand-2">{t("Open")}</Link>
        </div>
      )}
    </div>
  );
}
