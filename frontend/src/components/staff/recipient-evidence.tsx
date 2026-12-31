"use client";

import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { useT } from "@/components/staff/staff-language";

/**
 * How staff verified who a parcel belongs to. Mirrors verifyEvidence on the server, which checks the
 * typed label identifier against the directory and rejects anything incomplete. There is deliberately
 * no "name" option, and an ID card on its own is not an option either.
 */
export interface RecipientEvidenceValue {
  method: "" | "student_id_on_label" | "university_email_on_label" | "delivery_reference_on_label" | "unique_name_match" | "in_person_shipment_record";
  labelIdentifier: string;
  idCardChecked: boolean;
  shipmentRecordType: "" | "courier_app" | "online_store_order" | "courier_email";
  shipmentReference: string;
  recordShowsTrackingAndRecipient: boolean;
}

export const EMPTY_EVIDENCE: RecipientEvidenceValue = { method: "", labelIdentifier: "", idCardChecked: false, shipmentRecordType: "", shipmentReference: "", recordShowsTrackingAndRecipient: false };

/** Complete enough to send (the server still decides whether it matches). */
export function evidenceComplete(v: RecipientEvidenceValue) {
  if (v.method === "unique_name_match") return v.labelIdentifier.trim().length >= 2;
  if (v.method === "student_id_on_label" || v.method === "university_email_on_label" || v.method === "delivery_reference_on_label") return v.labelIdentifier.trim().length >= 3;
  if (v.method === "in_person_shipment_record") return v.idCardChecked && v.recordShowsTrackingAndRecipient && !!v.shipmentRecordType && v.shipmentReference.trim().length >= 4;
  return false;
}

/** The API payload: only the fields the chosen method uses. */
export function evidencePayload(v: RecipientEvidenceValue, labelName?: string) {
  if (v.method === "unique_name_match") return { method: v.method, labelName: labelName?.trim() ?? v.labelIdentifier.trim() };
  // A reference is checked against the name on the label too (scenario: reference of one student, name of another).
  if (v.method === "delivery_reference_on_label") return { method: v.method, labelIdentifier: v.labelIdentifier.trim(), ...(labelName?.trim() ? { labelName: labelName.trim() } : {}) };
  if (v.method === "in_person_shipment_record") return { method: v.method, idCardChecked: v.idCardChecked, shipmentRecordType: v.shipmentRecordType, shipmentReference: v.shipmentReference.trim(), recordShowsTrackingAndRecipient: v.recordShowsTrackingAndRecipient };
  return { method: v.method, labelIdentifier: v.labelIdentifier.trim() };
}

export function RecipientEvidencePicker({ id, value, onChange, error }: { id: string; value: RecipientEvidenceValue; onChange: (v: RecipientEvidenceValue) => void; error?: string }) {
  const { t } = useT();
  const set = (patch: Partial<RecipientEvidenceValue>) => onChange({ ...value, ...patch });
  const onLabel = value.method === "student_id_on_label" || value.method === "university_email_on_label" || value.method === "delivery_reference_on_label";
  return (
    <div className="space-y-3">
      <Field label={t("How was the recipient verified?")} htmlFor={id} error={error} hint={t("A name alone isn't proof — if you can't verify, save the parcel as unmatched.")}>
        <Select id={id} value={value.method} onChange={(e) => onChange({ ...EMPTY_EVIDENCE, method: e.target.value as RecipientEvidenceValue["method"] })} aria-invalid={!!error} className="h-12">
          <option value="">{t("Choose…")}</option>
          <option value="student_id_on_label">{t("Student ID printed on the label")}</option>
          <option value="university_email_on_label">{t("University email printed on the label")}</option>
          <option value="delivery_reference_on_label">{t("Mail2Go reference printed on the label")}</option>
          <option value="in_person_shipment_record">{t("Student in person with a shipment record")}</option>
        </Select>
      </Field>
      {onLabel && (
        <Field label={value.method === "student_id_on_label" ? t("Student ID as printed on the label") : value.method === "delivery_reference_on_label" ? t("Mail2Go reference as printed on the label") : t("Email as printed on the label")} htmlFor={`${id}-label`} hint={t("Type or scan it from the parcel. It must match the selected student's record.")}>
          <Input id={`${id}-label`} value={value.labelIdentifier} onChange={(e) => set({ labelIdentifier: e.target.value })} inputMode={value.method === "university_email_on_label" ? "email" : "text"} autoComplete="off" autoCapitalize="none" spellCheck={false} className="h-12" maxLength={200} />
        </Field>
      )}
      {value.method === "in_person_shipment_record" && (
        <div className="space-y-3 rounded-lg border border-line p-3">
          <Checkbox id={`${id}-card`} checked={value.idCardChecked} onChange={(v) => set({ idCardChecked: v })} label={t("I checked the student's ID card")} description={t("Don't photograph or copy the card.")} />
          <Field label={t("Shipment record shown by the student")} htmlFor={`${id}-type`}>
            <Select id={`${id}-type`} value={value.shipmentRecordType} onChange={(e) => set({ shipmentRecordType: e.target.value as RecipientEvidenceValue["shipmentRecordType"] })} className="h-12">
              <option value="">{t("Choose…")}</option>
              <option value="courier_app">{t("Courier app (signed in)")}</option>
              <option value="online_store_order">{t("Online store order (signed in)")}</option>
              <option value="courier_email">{t("Courier or store email")}</option>
            </Select>
          </Field>
          <Field label={t("Order or shipment reference")} htmlFor={`${id}-ref`} hint={t("Stored only as a short fingerprint for the audit log.")}>
            <Input id={`${id}-ref`} value={value.shipmentReference} onChange={(e) => set({ shipmentReference: e.target.value })} autoComplete="off" autoCapitalize="characters" spellCheck={false} className="h-12" maxLength={80} />
          </Field>
          <Checkbox id={`${id}-match`} checked={value.recordShowsTrackingAndRecipient} onChange={(v) => set({ recordShowsTrackingAndRecipient: v })} label={t("The record shows this tracking number and matching recipient details")} description={t("A tracking number alone is not enough.")} />
        </div>
      )}
    </div>
  );
}
