"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Checkbox, Field, Textarea } from "@/components/ui/form";
import { PageHeader } from "@/components/staff/staff-nav";
import { useT } from "@/components/staff/staff-language";
import { decideClaim, staffClaims, type StaffClaim } from "@/lib/services/delivery-client";

const SOURCE: Record<string, string> = { online_store_order: "Online store order", courier_app: "Courier app", courier_email: "Courier or store email" };

/**
 * Ownership claims for unidentified parcels at this centre (live API). Approving needs the shipment
 * record verified; the server then runs the normal recipient assignment (supervisor-only when the parcel
 * already has a recipient or when students compete), and never marks anything Ready.
 */
export function ClaimsQueue() {
  const { t } = useT();
  const [claims, setClaims] = useState<StaffClaim[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => void staffClaims().then((r) => (r.ok ? setClaims(r.value) : setError(r.error.message))), []);
  useEffect(load, [load]);
  return (
    <>
      <PageHeader title={t("Ownership claims")} subtitle={t("Students claiming parcels that arrived without a usable identifier.")} />
      {error && <Alert tone="danger" live>{error}</Alert>}
      {claims && !claims.length && <p className="text-muted">{t("No open claims.")}</p>}
      <ul className="space-y-4">{claims?.map((c) => <ClaimCard key={c.id} claim={c} onDone={load} />)}</ul>
    </>
  );
}

function ClaimCard({ claim: c, onDone }: { claim: StaffClaim; onDone: () => void }) {
  const { t } = useT();
  const [verified, setVerified] = useState(false);
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const correction = !!c.currentStudentId && c.currentStudentId !== c.studentId;
  const act = async (body: Parameters<typeof decideClaim>[1]) => {
    setBusy(true); setMsg(null);
    const r = await decideClaim(c.id, body);
    setBusy(false);
    if (!r.ok) return setMsg(r.error.message);
    onDone();
  };
  return (
    <li className="rounded-xl bg-surface p-4" data-testid="claim-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-mono font-semibold [overflow-wrap:anywhere]">{c.trackingNumber}</p>
        <p className="text-sm text-muted">{t("Label")}: <span className="text-ink">{c.labelName}</span></p>
      </div>
      <p className="mt-1 text-sm">{t("Claimed by")} <span className="font-semibold">{c.studentName}</span> · {c.studentNumber}</p>
      <p className="mt-1 text-sm text-muted">{t(SOURCE[c.evidenceType] ?? c.evidenceType)} · {t("record fingerprint")} {c.evidenceFingerprint}{c.courier ? ` · ${c.courier}` : ""}</p>
      {c.evidenceNote && <p className="mt-2 rounded-xl bg-bg p-3 text-sm [overflow-wrap:anywhere]">{c.evidenceNote}</p>}
      {c.openClaimsForParcel > 1 && <Alert tone="warning" className="mt-3">{t("{n} students have claimed this parcel. A supervisor must decide.", { n: c.openClaimsForParcel })}</Alert>}
      {correction && <Alert tone="warning" className="mt-3">{t("This parcel already has a recipient. Approving changes it: supervisor only, with a reason.")}</Alert>}
      <div className="mt-3 space-y-3">
        <Checkbox id={`verified-${c.id}`} checked={verified} onChange={setVerified} label={t("I verified the student's shipment record shows this tracking number and matching recipient details")} />
        {correction && <Field label={t("Reason for the correction")} htmlFor={`reason-${c.id}`}><Textarea id={`reason-${c.id}`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>}
        <Field label={t("Note to the student (for more information or rejection)")} htmlFor={`note-${c.id}`}><Textarea id={`note-${c.id}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
        {msg && <Alert tone="danger" live>{msg}</Alert>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy || !verified || (correction && reason.trim().length < 10)} onClick={() => void act({ decision: "approve", recordVerified: true, ...(correction ? { reason: reason.trim() } : {}) })} className="min-h-11 rounded-lg bg-brand-2 px-4 text-sm font-semibold text-white disabled:opacity-50">{t("Approve and assign")}</button>
          <button type="button" disabled={busy || note.trim().length < 5} onClick={() => void act({ decision: "more_info", note: note.trim() })} className="min-h-11 rounded-lg border border-line px-4 text-sm font-semibold text-ink disabled:opacity-50">{t("Ask for more information")}</button>
          <button type="button" disabled={busy || note.trim().length < 5} onClick={() => void act({ decision: "reject", note: note.trim() })} className="min-h-11 rounded-lg border border-danger/40 px-4 text-sm font-semibold text-danger disabled:opacity-50">{t("Reject")}</button>
        </div>
      </div>
    </li>
  );
}
