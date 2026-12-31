"use client";

import { BellRingingIcon, CheckIcon, CaretRightIcon, QrCodeIcon, WarningIcon, MapPinIcon, PauseCircleIcon, PlayIcon, UserFocusIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { HoldReason, Student } from "@/lib/types";
import { HOLD_REASON_LABEL, readinessProblems } from "@/lib/domain/engine";
import { shortLocation, SIZE_LABEL } from "@/lib/domain/format";
import { useParcel, useData, useViewer } from "@/lib/demo/hooks";
import { services } from "@/lib/services";
import { StatusBadge } from "@/components/parcel/status-badge";
import { ShelfPicker } from "./shelf-picker";
import { useOnline } from "@/lib/staff/device";
import { useT } from "@/components/staff/staff-language";
import { cn } from "@/lib/cn";
import { StudentPicker } from "./student-picker";
import { EMPTY_EVIDENCE, evidenceComplete, evidencePayload, RecipientEvidencePicker, type RecipientEvidenceValue } from "./recipient-evidence";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Select, Textarea } from "@/components/ui/form";
import { toast } from "@/components/demo/toast";

export function ParcelManager({ parcelId }: { parcelId: string }) {
  const r = useParcel(parcelId);
  const data = useData();
  const [error, setError] = useState<string | null>(null);
  const [editingShelf, setEditingShelf] = useState(false);
  const [shelf, setShelf] = useState<string | null>(null);
  const [checks, setChecks] = useState({ studentConfirmed: false, locationConfirmed: false, physicallyPresent: false });
  const live = !!useViewer();
  const online = useOnline();
  const { t, location: fmtLocation, when } = useT();
  const [holdOpen, setHoldOpen] = useState(false);
  const [holdReason, setHoldReason] = useState<HoldReason>("missing_on_shelf");
  const [holdNote, setHoldNote] = useState("");
  const [recipient, setRecipient] = useState<Student | null>(null);
  const [correctionReason, setCorrectionReason] = useState("");
  const [recipientEvidence, setRecipientEvidence] = useState<RecipientEvidenceValue>(EMPTY_EVIDENCE);
  const [justReady, setJustReady] = useState(false);
  const [searchNote, setSearchNote] = useState("");
  const [guidedCollection, setGuidedCollection] = useState(false);
  const pathname = usePathname();
  const shelfCloseRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!editingShelf) return;
    shelfCloseRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setEditingShelf(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingShelf]);

  if (!r) return <p className="text-muted">{t("Parcel not found.")}</p>;
  const { parcel, student, location, credential, centre } = r;
  const collection = data.collections.find((c) => c.parcelId === parcel.id);

  const act = async (fn: () => Promise<{ ok: boolean; error?: { message: string } }>, success?: string) => {
    setError(null);
    const res = await fn();
    if (!res.ok) setError(res.error!.message);
    else if (success) toast({ tone: "success", title: success });
    return res.ok;
  };

  const canEditShelf = ["received", "processing", "on_hold"].includes(parcel.status);
  const needsRecipient = !parcel.studentId || (parcel.status === "on_hold" && (parcel.holdReason === "wrong_recipient" || parcel.holdReason === "unmatched_recipient"));
  const problems = readinessProblems(data, parcel, checks);
  const staffBase = pathname.startsWith("/demo") ? "/demo/staff" : "/staff";
  const scanHref = `${staffBase}/scan?parcelId=${encodeURIComponent(parcel.id)}`;
  const guideStep = parcel.status === "ready" ? 3 : parcel.studentId && location ? 2 : parcel.studentId ? 2 : 1;

  return (
    <div className="space-y-5">
      <header>
        <StatusBadge status={parcel.status} long />
        <h2 className="mt-2 font-mono text-[22px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]">{parcel.trackingNumber}</h2>
        <p className="mt-0.5 text-sm text-muted">{parcel.courier} · {t(SIZE_LABEL[parcel.size])} · {centre.shortName}</p>
      </header>

      {/* Grouped details: who it's for and where it is — what staff need at the counter. */}
      <div className="divide-y divide-line overflow-hidden rounded-xl bg-surface sm:border sm:border-line">
        <div className="flex items-center gap-3 px-4 py-3">
          <span aria-hidden className={cn("grid size-10 shrink-0 place-items-center rounded-full text-sm font-semibold", student ? "bg-brand-2/10 text-brand-2" : "bg-danger-bg text-brand")}>
            {student ? student.name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0]).join("").toUpperCase() : "?"}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted">{t("Recipient")}</p>
            <div>
              <span className="block font-semibold [overflow-wrap:anywhere]">{student ? student.name : <span className="text-brand">{t("Unmatched")}</span>}</span>
              <span className="block text-[13px] text-muted [overflow-wrap:anywhere]">{student ? [student.studentNumber, student.residence].filter(Boolean).join(" · ") : `${t("Label")}: ${parcel.labelName}`}</span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3 px-4 py-3">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-2/10 text-brand-2"><MapPinIcon className="size-5" weight="fill" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted">{t("Shelf")}</p>
            <div>
              {location ? (
                <>
                  <span className="block font-mono text-xl font-semibold leading-tight">{shortLocation(location)}</span>
                  <span className="block text-[13px] text-muted">{fmtLocation(location)}</span>
                </>
              ) : parcel.status === "collected" ? (
                <span className="block font-semibold">{collection?.storageLocationLabel ?? "—"}</span>
              ) : (
                <span className="block font-semibold text-brand">{t("Not assigned")}</span>
              )}
            </div>
          </div>
          {canEditShelf && !editingShelf && (
            <button type="button" onClick={() => { setEditingShelf(true); setShelf(parcel.storageLocationId); }} className="min-h-11 shrink-0 rounded-lg px-3 text-sm font-semibold text-brand-2 hover:bg-bg">
              {location ? t("Move") : t("Assign shelf")}
            </button>
          )}
        </div>
        {parcel.notes && (
          <div className="px-4 py-3">
            <p className="text-xs text-muted">{t("Notes")}</p>
            <div className="text-sm [overflow-wrap:anywhere]">{parcel.notes}</div>
          </div>
        )}
        {parcel.status === "on_hold" && parcel.holdReason && (
          <div className="bg-danger-bg/60 px-4 py-3">
            <p className="text-xs font-semibold text-brand">{t("On hold")}</p>
            <div className="text-sm font-medium">
              {t(HOLD_REASON_LABEL[parcel.holdReason])}
              {parcel.holdNote && <span className="font-normal text-ink/80"> — {parcel.holdNote}</span>}
            </div>
          </div>
        )}
      </div>

      {error && (
        <Alert tone="danger" live title={t("Action blocked")}>
          {t(error)}
        </Alert>
      )}

      {needsRecipient && (
        <section className="rounded-xl border border-brand-2/25 bg-brand-2/[0.04] p-4" aria-labelledby="guided-collection-title">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-brand-2">{t("Same-visit collection")}</p>
              <h3 id="guided-collection-title" className="mt-1 text-lg font-semibold">{t("Verify student & collect")}</h3>
              <p className="mt-1 text-sm text-muted">{t("Use the existing parcel record. Verify ownership, prepare it, then scan the student's QR.")}</p>
            </div>
            {!guidedCollection && <Button variant="secondary" onClick={() => { setGuidedCollection(true); window.setTimeout(() => document.getElementById(`recipient-${parcel.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 0); }}>{t("Start")}</Button>}
          </div>
          {guidedCollection && (
            <ol className="mt-4 grid gap-2 sm:grid-cols-4" aria-label={t("Same-visit collection progress")}>
              {[
                [1, t("Verify recipient"), guideStep >= 1],
                [2, t("Prepare for collection"), guideStep >= 2],
                [3, t("Scan pickup QR"), guideStep >= 3],
                [4, t("Complete handover"), parcel.status === "collected"],
              ].map(([number, label, complete]) => (
                <li key={number as number} className={cn("flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium", complete ? "border-success/30 bg-success-bg text-success" : "border-line bg-surface text-muted")}>
                  <span className={cn("grid size-6 shrink-0 place-items-center rounded-full text-[11px]", complete ? "bg-success text-white" : "border border-line")}>{complete ? "✓" : number}</span>
                  <span>{label as string}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {/* Exception: unmatched or wrong recipient */}
      {needsRecipient && parcel.status !== "collected" && parcel.status !== "ready" && (
        <section id={`recipient-${parcel.id}`} className="scroll-mt-24 space-y-3 rounded-lg border border-danger/20 p-4">
          <h3 className="flex items-center gap-2 font-semibold">
            <UserFocusIcon className="size-4 text-brand" aria-hidden /> {parcel.studentId ? t("Correct the recipient") : t("Match to a student")}
          </h3>
          <StudentPicker id={`recipient-${parcel.id}`} value={recipient} onChange={setRecipient} />
          {/* Changing an existing recipient is a correction: it is audited with a reason, and old QR codes and emails are cancelled. */}
          {recipient && <RecipientEvidencePicker id={`recipient-evidence-${parcel.id}`} value={recipientEvidence} onChange={setRecipientEvidence} />}
          {parcel.studentId && <p className="text-sm text-muted">{t("Changing an existing recipient needs a supervisor.")}</p>}
          {parcel.studentId && <Field label={t("Reason for the correction")} htmlFor={`recipient-reason-${parcel.id}`} hint={t("Required. At least 10 characters; kept in the audit log.")}>
            <Textarea id={`recipient-reason-${parcel.id}`} value={correctionReason} maxLength={300} onChange={(e) => setCorrectionReason(e.target.value)} />
          </Field>}
          <Button
           
            disabled={!recipient || !evidenceComplete(recipientEvidence) || (!!parcel.studentId && correctionReason.trim().length < 10)}
            onClick={async () => {
              if (await act(() => services.parcels.assignRecipient(parcel.id, recipient!.id, parcel.studentId ? correctionReason.trim() : undefined, evidencePayload(recipientEvidence)), t("Matched to {name}", { name: recipient!.name }))) { setRecipient(null); setCorrectionReason(""); setRecipientEvidence(EMPTY_EVIDENCE); }
            }}
          >
            {t("Save recipient")}
          </Button>
        </section>
      )}

      {/* Shelf editor: bottom sheet on phones, dialog on larger screens */}
      {canEditShelf && editingShelf && (
        <div className="fixed inset-0 z-[80] flex items-end bg-black/45 pb-[env(safe-area-inset-bottom)] sm:items-center sm:justify-center sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditingShelf(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="change-storage-title" className="flex min-h-[calc(100dvh-env(safe-area-inset-bottom))] max-h-[calc(100dvh-env(safe-area-inset-bottom))] w-full min-w-0 flex-col overflow-hidden rounded-t-2xl bg-surface shadow-2xl sm:min-h-0 sm:max-h-[min(720px,calc(100dvh-3rem))] sm:max-w-lg sm:rounded-2xl">
            <div aria-hidden className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line sm:hidden" />
            <header className="flex shrink-0 items-center justify-between gap-3 px-4 pb-2 pt-2 sm:px-5 sm:pt-4">
              <button ref={shelfCloseRef} type="button" onClick={() => setEditingShelf(false)} className="min-h-11 shrink-0 px-1 text-[15px] text-brand-2">{t("Cancel")}</button>
              <h2 id="change-storage-title" className="truncate text-[17px] font-semibold">{t("Move parcel")}</h2>
              <button type="button" disabled={!shelf} onClick={async () => { if (await act(() => services.storage.assign(parcel.id, shelf!), t("Shelf saved"))) setEditingShelf(false); }} className="min-h-11 shrink-0 px-1 text-[15px] font-semibold text-brand-2 disabled:text-muted/60">{t("Save")}</button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5">
              <p className="mb-3 text-sm text-muted">
                {t("Now on")} <strong className="font-mono font-semibold text-ink">{location ? shortLocation(location) : t("Not assigned")}</strong>
              </p>
              <ShelfPicker
                centreId={parcel.collectionCentreId}
                parcelSize={parcel.size}
                value={shelf}
                onChange={setShelf}
                studentId={parcel.studentId}
                parcelId={parcel.id}
                autoSelect={!parcel.storageLocationId}
              />
            </div>
          </section>
        </div>
      )}

      {/* Lifecycle actions */}
      {parcel.status === "received" && (
        <Button className="w-full" onClick={() => act(() => services.parcels.startProcessing(parcel.id), t("Processing started"))}>
          <PlayIcon className="size-4" aria-hidden /> {t("Start processing")}
        </Button>
      )}

      {parcel.status === "processing" && (() => {
        // One ordered checklist; the button explains the single next thing to do.
        const steps = [
          { id: "chk-student", key: "studentConfirmed" as const, label: t("Recipient matches the label"), detail: student ? `${student.name} (${student.studentNumber})` : null, blocked: !parcel.studentId },
          { id: "chk-location", key: "locationConfirmed" as const, label: t("Shelf location is correct"), detail: location ? fmtLocation(location) : null, blocked: !location },
          { id: "chk-present", key: "physicallyPresent" as const, label: t("Parcel is physically on the shelf"), detail: t("I've placed it and can see it."), blocked: false },
        ];
        const nextStep = steps.findIndex((st) => st.blocked || !checks[st.key]);
        const reason = !parcel.studentId
          ? t("Match this parcel to a student first.")
          : !location
            ? t("Assign a shelf first.")
            : nextStep >= 0
              ? t("Complete step {n} to continue.", { n: nextStep + 1 })
              : !online
                ? t("You're offline. Registering, readiness and handovers are paused until the connection returns.")
                : null;
        return (
          <section aria-labelledby="ready-h">
            <div className="flex items-baseline justify-between gap-3 px-1">
              <h3 id="ready-h" className="text-[15px] font-semibold">{t("Before marking ready")}</h3>
              <span className="text-xs text-muted">{t("{done} of {total}", { done: steps.filter((st) => !st.blocked && checks[st.key]).length, total: steps.length })}</span>
            </div>
            <ul className="mt-2 divide-y divide-line overflow-hidden rounded-xl bg-surface sm:border sm:border-line">
              {steps.map((st) => {
                const done = !st.blocked && checks[st.key];
                if (st.blocked) {
                  return (
                    <li key={st.id} className="flex min-h-14 items-center gap-3 px-4 py-3">
                      <span aria-hidden className="size-6 shrink-0 rounded-full border-2 border-dashed border-line" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] text-ink">{st.label}</span>
                        {st.key !== "locationConfirmed" && <span className="block text-[13px] text-muted">{t("Match the student above first.")}</span>}
                      </span>
                      {st.key === "locationConfirmed" && (
                        <button type="button" onClick={() => { setEditingShelf(true); setShelf(parcel.storageLocationId); }} className="min-h-11 shrink-0 rounded-full bg-brand-2/10 px-4 text-sm font-semibold text-brand-2">{t("Assign shelf")}</button>
                      )}
                    </li>
                  );
                }
                return (
                  <li key={st.id}>
                    <label htmlFor={st.id} className="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-3 active:bg-bg">
                      {/* The real checkbox sits invisibly over the circle, so it keeps native focus, hit area and automation. */}
                      <span className="relative grid size-6 shrink-0">
                        <input id={st.id} type="checkbox" className="peer absolute inset-0 m-0 size-6 cursor-pointer appearance-none rounded-full" checked={checks[st.key]} onChange={(e) => setChecks((c) => ({ ...c, [st.key]: e.target.checked }))} />
                        <span aria-hidden className={cn("pointer-events-none grid size-6 place-items-center rounded-full border-2 transition peer-focus-visible:ring-2 peer-focus-visible:ring-brand-2/40", done ? "border-success bg-success text-white" : "border-line")}>
                          {done && <CheckIcon className="size-3.5" weight="bold" />}
                        </span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] text-ink">{st.key === "physicallyPresent" ? t("Parcel is on the shelf") : st.label}</span>
                        {st.detail && <span className="block truncate text-[13px] text-muted">{st.detail}</span>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <Button
              size="lg"
              className="mt-3 w-full disabled:bg-line disabled:text-muted disabled:opacity-100"
              disabled={problems.length > 0 || !online}
              aria-describedby={reason ? "ready-reason" : undefined}
              onClick={async () => {
                const res = await services.parcels.markReady(parcel.id, checks);
                if (!res.ok) return setError(res.error.message);
                setChecks({ studentConfirmed: false, locationConfirmed: false, physicallyPresent: false });
                setJustReady(true);
                toast({ tone: "success", title: t("Marked ready"), body: t("Pickup code {code} issued.", { code: res.value.credential.code }) });
                toast({ tone: "email", title: live ? t("Ready email queued") : t("Demo email generated — not actually sent"), body: `${t("To")} ${student?.email}: "${t("Your parcel is ready for collection")}"` });
              }}
            >
              {online ? t("Mark ready & notify student") : t("Offline — can't mark ready")}
            </Button>
            <p id="ready-reason" className="mt-2 text-center text-[13px] text-muted">{reason ?? t("The student is emailed once you mark it ready.")}</p>
          </section>
        );
      })()}

      {parcel.status === "on_hold" && (
        <Button className="w-full" variant="secondary" disabled={!parcel.studentId} onClick={() => act(() => services.parcels.releaseHold(parcel.id), t("Released back to processing"))}>
          <PlayIcon className="size-4" aria-hidden /> {t("Release hold → processing")}
        </Button>
      )}

      {parcel.status === "ready" && justReady && (
        <div role="status" className="rounded-lg border-l-4 border-success bg-success-bg p-3 text-sm">
          <p className="font-semibold text-brand">{t("Marked ready")}</p>
          <p className="mt-0.5 text-ink/80">{t("{name} has been sent their pickup QR. Keep the parcel on {shelf}.", { name: student?.preferredName ?? student?.name ?? "", shelf: location ? fmtLocation(location) : "—" })}</p>
        </div>
      )}

      {guidedCollection && parcel.status === "ready" && (
        <section className="rounded-xl border border-brand-2/25 bg-brand-2/[0.04] p-4" aria-labelledby="scan-next-title">
          <p className="text-xs font-semibold uppercase tracking-[0.1em] text-brand-2">{t("Next step")}</p>
          <h3 id="scan-next-title" className="mt-1 font-semibold">{t("Ask the student to open their pickup QR")}</h3>
          <p className="mt-1 text-sm text-muted">{t("The student must sign in to their Mail2Go account and show the newly issued QR. Then use the existing Pickup scanner to verify ID and complete handover.")}</p>
          <Link href={scanHref} className="mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-brand-2 px-4 text-center text-sm font-semibold text-white hover:bg-brand-2/90 sm:w-auto">
            {t("Open pickup scanner")}
          </Link>
        </section>
      )}

      {parcel.status === "ready" && !guidedCollection && (
        <section className="space-y-2" aria-label={t("Collection")}>
          <Link href={scanHref} className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-brand-2 px-4 text-[16px] font-semibold text-white active:brightness-95">
            <QrCodeIcon className="size-5" aria-hidden /> {t("Hand over parcel")}
          </Link>
          <Button variant="secondary" className="min-h-12 w-full rounded-xl" onClick={() => act(() => services.notifications.sendReminder(parcel.id), live ? t("Reminder email queued") : t("Reminder generated (demo email)"))}>
            <BellRingingIcon className="size-4" aria-hidden /> {t("Remind student")}
          </Button>
          {credential && <p className="px-1 pt-1 text-[13px] text-muted">
            {t("Pickup code")} <span className="font-mono font-semibold text-ink">{credential.code}</span> · {t("issued")} {when(credential.issuedAt)}
          </p>}
        </section>
      )}

      {(parcel.status === "received" || parcel.status === "processing" || parcel.status === "ready") && (
        <section>
          {!holdOpen ? (
            <div>
              <h3 className="mb-1.5 px-1 text-xs font-semibold uppercase tracking-[0.08em] text-muted">{t("Problem with this parcel?")}</h3>
              <div className="divide-y divide-line overflow-hidden rounded-xl bg-surface sm:border sm:border-line">
                <button type="button" onClick={() => setHoldOpen(true)} className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-[15px] font-medium text-ink hover:bg-bg">
                  <PauseCircleIcon className="size-5 shrink-0 text-muted" aria-hidden /> <span className="flex-1">{t("Place on hold…")}</span> <CaretRightIcon className="size-4 text-muted" aria-hidden />
                </button>
                <button type="button" onClick={() => { setHoldReason("missing_on_shelf"); setHoldOpen(true); }} className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-[15px] font-medium text-brand hover:bg-danger-bg">
                  <WarningIcon className="size-5 shrink-0" aria-hidden /> <span className="flex-1">{t("Report missing parcel")}</span> <CaretRightIcon className="size-4 text-muted" aria-hidden />
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 rounded-lg border border-danger/20 p-4">
              <Field label={t("Reason")} htmlFor="hold-reason">
                <Select id="hold-reason" value={holdReason} onChange={(e) => setHoldReason(e.target.value as HoldReason)}>
                  {holdReason === "missing_on_shelf" && <option value="missing_on_shelf">{t(HOLD_REASON_LABEL.missing_on_shelf)}</option>}
                  {Object.entries(HOLD_REASON_LABEL).filter(([k]) => k !== "missing_on_shelf").map(([k, v]) => (
                    <option key={k} value={k}>
                      {t(v)}
                    </option>
                  ))}
                </Select>
              </Field>
                <Field label={t("Note")} htmlFor="hold-note">
                <Textarea id="hold-note" value={holdNote} onChange={(e) => setHoldNote(e.target.value)} placeholder={holdReason === "damaged" ? t("Record visible damage, packaging condition, time and who was notified.") : holdReason === "missing_on_shelf" ? t("Record the last shelf checked, search time and staff initials.") : undefined} />
              </Field>
              {(holdReason === "damaged" || holdReason === "missing_on_shelf") && <p className="text-xs text-muted">{t("Evidence note required for this exception. Follow university policy for photographs; do not upload student IDs or personal documents.")}</p>}
              {parcel.status === "ready" && <p className="text-sm text-muted">{t("The student's pickup QR will stop working immediately.")}</p>}
              <div className="flex gap-2">
                <Button
                 
                  variant="danger"
                  disabled={(holdReason === "damaged" || holdReason === "missing_on_shelf") && holdNote.trim().length < 10}
                  onClick={async () => {
                    if (await act(() => services.parcels.placeOnHold(parcel.id, holdReason, holdNote), t("Placed on hold"))) {
                      setHoldOpen(false);
                      setHoldNote("");
                    }
                  }}
                >
                  {t("Confirm hold")}
                </Button>
                <Button variant="ghost" onClick={() => setHoldOpen(false)}>
                  {t("Cancel")}
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      {collection && (
        <Alert tone="success" title={`${t("Collected")} ${when(collection.collectedAt)}`}>
          {collection.identityMethod === "authorized_proxy" ? `${t("By authorised proxy")} ${collection.proxyName} · ${t("Reference")} ${collection.proxyAuthorizationRef}` : t("Student ID verified")} · {t("from")}{" "}
          {collection.storageLocationLabel}
        </Alert>
      )}

      {parcel.status === "on_hold" && parcel.holdReason === "missing_on_shelf" && (
        <section className="space-y-3 border-t border-line pt-4" aria-labelledby="shelf-search-heading">
          <h3 id="shelf-search-heading" className="font-semibold">{t("Record shelf search")}</h3>
          <Textarea value={searchNote} onChange={(e) => setSearchNote(e.target.value)} placeholder={t("Where did you search and what did you check?")} />
          <div className="flex flex-wrap gap-2">
            <Button onClick={async () => { const r = await services.parcels.recordShelfSearch(parcel.id, { found: true, searchedLocationId: parcel.storageLocationId ?? undefined, note: searchNote }); if (r.ok) { setSearchNote(""); toast({ tone: "success", title: t("Shelf search recorded") }); } else setError(r.error.message); }}>{t("Found parcel")}</Button>
            <Button variant="secondary" onClick={async () => { const r = await services.parcels.recordShelfSearch(parcel.id, { found: false, searchedLocationId: parcel.storageLocationId ?? undefined, note: searchNote }); if (r.ok) { setSearchNote(""); toast({ tone: "success", title: t("Search attempt recorded") }); } else setError(r.error.message); }}>{t("Still missing")}</Button>
          </div>
        </section>
      )}
    </div>
  );
}
