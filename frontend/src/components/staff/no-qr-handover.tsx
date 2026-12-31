"use client";

import { terms } from "@/lib/organization";
import { useMemo, useState } from "react";
import { WarningOctagonIcon } from "@phosphor-icons/react";
import { useData } from "@/lib/demo/hooks";
import { exceptionHandover } from "@/lib/services/api-client";
import { applyScoped } from "@/lib/services/api";
import { hasPermission, useAdminAccess } from "@/lib/services/use-admin-access";
import { useT } from "@/components/staff/staff-language";
import { Alert } from "@/components/ui/alert";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { toast } from "@/components/demo/toast";
import { cn } from "@/lib/cn";

/**
 * Controlled "no phone / no QR" handover. Shown only to staff holding the
 * pickup.exception permission (the server re-checks it, the centre policy,
 * the ID digits and the reason). Everyone else sees the escalation route.
 */
export function NoQrHandover() {
  const { t } = useT();
  const data = useData();
  const { access, loading } = useAdminAccess();
  const allowed = hasPermission(access, "pickup.exception");
  const [parcelId, setParcelId] = useState("");
  const [method, setMethod] = useState<"student_id_card" | "mobile_student_id">("student_id_card");
  const [last4, setLast4] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = useMemo(() => data.parcels.filter((p) => p.status === "ready" && p.studentId && (!access || access.permissions["pickup.exception"]?.includes(p.collectionCentreId))), [data.parcels, access]);
  const student = (id: string | null) => data.students.find((s) => s.id === id);

  async function submit() {
    setBusy(true);
    setError(null);
    const res = await exceptionHandover({ parcelId, identityConfirmed: confirmed, identityMethod: method, idLast4: last4, reason });
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    if (res.scoped) applyScoped(res.scoped);
    toast({ tone: "success", title: t("Parcel collected"), body: t("No-QR handover recorded for audit.") });
    setParcelId("");
    setLast4("");
    setReason("");
    setConfirmed(false);
  }

  if (access?.unavailable?.includes("pickup.exception")) return null; // this server has no such handover
  return (
    <details className="rounded-lg border border-line p-3 text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-medium">
        <WarningOctagonIcon className="size-5 text-brand" aria-hidden /> {t("Student can't show a QR?")}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-muted">{t("First ask them to read the pickup code from the app — enter it above. Without a code, only authorised staff can hand over after checking the student ID card.")}</p>
        {loading ? null : !allowed ? (
          <Alert tone="info">{t("Your account isn't authorised for no-QR handovers. Ask a supervisor.")}</Alert>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Field label={t("Parcel")} htmlFor="noqr-parcel">
              <Select id="noqr-parcel" value={parcelId} onChange={(e) => { setParcelId(e.target.value); setConfirmed(false); }} className="h-12" required>
                <option value="">{t("Choose a ready parcel")}</option>
                {ready.map((p) => (
                  <option key={p.id} value={p.id}>{p.trackingNumber} · {student(p.studentId)?.name ?? ""}</option>
                ))}
              </Select>
            </Field>
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium">{t("ID shown")}</legend>
              <div className="grid grid-cols-2 gap-2">
                {([["student_id_card", terms("Physical student ID")], ["mobile_student_id", terms("Mobile student ID")]] as const).map(([k, label]) => (
                  <label key={k} className={cn("flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border px-2 text-[13px] font-medium", method === k ? "border-brand-2 text-brand-2" : "border-line text-muted")}>
                    <input type="radio" name="noqr-method" value={k} checked={method === k} onChange={() => setMethod(k)} className="size-4" /> {t(label)}
                  </label>
                ))}
              </div>
            </fieldset>
            <Field label={t("Last 4 digits of the student ID")} htmlFor="noqr-last4" hint={t("Required without a QR. Compared with the record, never stored.")}>
              <Input id="noqr-last4" value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} className="h-12 w-32 font-mono" inputMode="numeric" autoComplete="off" maxLength={4} required pattern="[0-9]{4}" />
            </Field>
            <Field label={t("Why is the QR unavailable?")} htmlFor="noqr-reason">
              <Textarea id="noqr-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={280} required minLength={10} />
            </Field>
            {parcelId && (
              <Checkbox id="noqr-confirm" checked={confirmed} onChange={setConfirmed} label={t("I checked the student ID card matches")} description={`${student(data.parcels.find((p) => p.id === parcelId)?.studentId ?? null)?.name ?? ""} · ${student(data.parcels.find((p) => p.id === parcelId)?.studentId ?? null)?.studentNumber ?? ""}`} />
            )}
            {error && <Alert tone="danger" live>{error}</Alert>}
            <button type="submit" disabled={!parcelId || last4.length !== 4 || reason.trim().length < 10 || !confirmed || busy} className="flex h-12 w-full items-center justify-center rounded-lg bg-warning px-4 text-[15px] font-semibold text-white disabled:opacity-50">
              {busy ? t("Confirming…") : t("Confirm no-QR handover")}
            </button>
          </form>
        )}
      </div>
    </details>
  );
}
