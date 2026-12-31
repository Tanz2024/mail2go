"use client";

import { terms } from "@/lib/organization";
import { useState } from "react";
import type { CentrePolicy, CentrePolicyVersion } from "@/lib/domain/policy";
import { IDENTITY_METHODS, PARCEL_CATEGORIES } from "@/lib/types";
import { adminRequest } from "@/lib/services/api-client";
import { ActionError, AdminFrame, DataTable, fmtDate, Loading, useAdmin } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";

interface CentrePolicies { centreId: string; centreName: string; effective: { version: number; policy: CentrePolicy; effectiveFrom: string | null; changeNote: string }; history: CentrePolicyVersion[]; enforcedFields?: (keyof CentrePolicy)[] }

/** Plain names for the settings a deployment says it enforces. */
const FIELD_LABEL: Partial<Record<keyof CentrePolicy, string>> = { timeZone: "time zone", operatingHours: "opening hours", closures: "closures", holdingPeriodDays: "holding period", gracePeriodDays: "grace period", escalationAfterDays: "escalation", returnToSender: "return to sender" };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const METHOD_LABEL: Record<string, string> = { student_id_card: terms("Physical student ID"), mobile_student_id: terms("Mobile student ID"), manual_attestation: "Manual attestation (restricted)", authorized_proxy: "Approved proxy" };

function Editor({ item, onSaved }: { item: CentrePolicies; onSaved: () => void }) {
  const [p, setP] = useState<CentrePolicy>(item.effective.policy);
  const [note, setNote] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [closure, setClosure] = useState({ date: "", label: "" });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const num = (v: string) => Math.max(0, Math.floor(Number(v) || 0));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const id = (k: string) => `${item.centreId}-${k}`;

  async function save() {
    setError(null);
    setSaved(false);
    const r = await adminRequest("/policies", { method: "POST", body: { centreId: item.centreId, changeNote: note, policy: p, ...(effectiveFrom ? { effectiveFrom: new Date(`${effectiveFrom}T00:00:00+08:00`).toISOString() } : {}) } });
    if (!r.ok) return setError(r.error.message);
    setSaved(true);
    setNote("");
    onSaved();
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Holding period (open days)" htmlFor={id("hold")}><Input id={id("hold")} type="number" min={1} max={90} value={p.holdingPeriodDays} onChange={(e) => setP({ ...p, holdingPeriodDays: num(e.target.value) })} /></Field>
        <Field label="Grace period (open days)" htmlFor={id("grace")}><Input id={id("grace")} type="number" min={0} max={30} value={p.gracePeriodDays} onChange={(e) => setP({ ...p, gracePeriodDays: num(e.target.value) })} /></Field>
        <Field label="Escalate after (open days)" htmlFor={id("esc")}><Input id={id("esc")} type="number" min={1} max={120} value={p.escalationAfterDays} onChange={(e) => setP({ ...p, escalationAfterDays: num(e.target.value) })} /></Field>
        <Field label="Reminder days (comma-separated)" htmlFor={id("rem")}><Input id={id("rem")} value={p.reminderDays.join(", ")} onChange={(e) => setP({ ...p, reminderDays: e.target.value.split(",").map((x) => num(x)).filter(Boolean) })} /></Field>
        <Field label="Largest parcel accepted" htmlFor={id("size")}><Select id={id("size")} value={p.maxParcelSize} onChange={(e) => setP({ ...p, maxParcelSize: e.target.value as CentrePolicy["maxParcelSize"] })}><option value="S">Small</option><option value="M">Medium</option><option value="L">Large</option></Select></Field>
        <Field label="Shelf capacity (parcels, blank = slots only)" htmlFor={id("cap")}><Input id={id("cap")} type="number" min={1} value={p.shelfCapacity ?? ""} onChange={(e) => setP({ ...p, shelfCapacity: e.target.value ? num(e.target.value) : null })} /></Field>
        <Field label="Time zone" htmlFor={id("tz")}><Input id={id("tz")} value={p.timeZone} onChange={(e) => setP({ ...p, timeZone: e.target.value })} /></Field>
      </div>

      <fieldset className="rounded-xl bg-surface p-4">
        <legend className="px-1 text-sm font-semibold">Operating hours</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {DAYS.map((d, i) => {
            const h = p.operatingHours[i];
            const set = (v: CentrePolicy["operatingHours"][number]) => setP({ ...p, operatingHours: p.operatingHours.map((x, j) => (j === i ? v : x)) });
            return (
              <div key={d} className="flex flex-wrap items-center gap-2 text-sm">
                <label className="flex min-h-11 w-32 items-center gap-2"><input type="checkbox" className="size-4" checked={!!h} onChange={(e) => set(e.target.checked ? { open: "09:00", close: "17:00" } : null)} /> {d}</label>
                {h && <><Input aria-label={`${d} opens`} type="time" value={h.open} onChange={(e) => set({ ...h, open: e.target.value })} className="w-28" /><span aria-hidden>–</span><Input aria-label={`${d} closes`} type="time" value={h.close} onChange={(e) => set({ ...h, close: e.target.value })} className="w-28" /></>}
              </div>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="rounded-xl bg-surface p-4">
        <legend className="px-1 text-sm font-semibold">Holidays and special closures</legend>
        <ul className="mb-2 space-y-1 text-sm">
          {p.closures.map((c) => <li key={c.date} className="flex items-center justify-between gap-2"><span>{c.date} — {c.label}</span><Button size="sm" variant="ghost" onClick={() => setP({ ...p, closures: p.closures.filter((x) => x.date !== c.date) })} aria-label={`Remove closure ${c.date}`}>Remove</Button></li>)}
          {!p.closures.length && <li className="text-muted">No closures configured.</li>}
        </ul>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Date" htmlFor={id("cdate")}><Input id={id("cdate")} type="date" value={closure.date} onChange={(e) => setClosure({ ...closure, date: e.target.value })} /></Field>
          <Field label="Label" htmlFor={id("clabel")}><Input id={id("clabel")} value={closure.label} onChange={(e) => setClosure({ ...closure, label: e.target.value })} /></Field>
          <Button variant="secondary" disabled={!closure.date || !closure.label.trim()} onClick={() => { setP({ ...p, closures: [...p.closures.filter((c) => c.date !== closure.date), { date: closure.date, label: closure.label.trim() }].sort((a, b) => a.date.localeCompare(b.date)) }); setClosure({ date: "", label: "" }); }}>Add closure</Button>
        </div>
      </fieldset>

      <fieldset className="rounded-xl bg-surface p-4">
        <legend className="px-1 text-sm font-semibold">Identification and collection rules</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {IDENTITY_METHODS.map((m) => <label key={m} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={p.identification.allowedMethods.includes(m)} onChange={() => setP({ ...p, identification: { ...p.identification, allowedMethods: toggle(p.identification.allowedMethods, m) } })} /> {METHOD_LABEL[m]}</label>)}
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={p.identification.requireIdLast4} onChange={(e) => setP({ ...p, identification: { ...p.identification, requireIdLast4: e.target.checked } })} /> Require last 4 ID digits at handover</label>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={p.identification.allowQrUnavailableException} onChange={(e) => setP({ ...p, identification: { ...p.identification, allowQrUnavailableException: e.target.checked } })} /> Allow authorised no-QR exception handovers</label>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={p.proxy.enabled} onChange={(e) => setP({ ...p, proxy: { ...p.proxy, enabled: e.target.checked } })} /> Allow approved proxy collection</label>
          <Field label="Proxy permission lasts at most (days)" htmlFor={id("proxy")}><Input id={id("proxy")} type="number" min={1} max={30} value={p.proxy.maxValidityDays} onChange={(e) => setP({ ...p, proxy: { ...p.proxy, maxValidityDays: num(e.target.value) } })} /></Field>
        </div>
        <p className="mt-2 text-sm font-medium">Restricted categories (refused at intake)</p>
        <div className="flex flex-wrap gap-x-4">
          {PARCEL_CATEGORIES.map((c) => <label key={c} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={p.restrictedCategories.includes(c)} onChange={() => setP({ ...p, restrictedCategories: toggle(p.restrictedCategories, c) })} /> {c.replace("_", " ")}</label>)}
        </div>
      </fieldset>

      <fieldset className="rounded-xl bg-surface p-4">
        <legend className="px-1 text-sm font-semibold">Return to sender</legend>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={p.returnToSender.enabled} onChange={(e) => setP({ ...p, returnToSender: { ...p.returnToSender, enabled: e.target.checked } })} /> Allow authorised returns to sender</label>
        <Field label="Institutional approval reference (required to enable)" htmlFor={id("appr")} hint={terms("Record the approved policy or decision. UniMail never assumes approval.")}><Input id={id("appr")} value={p.returnToSender.approvalReference ?? ""} onChange={(e) => setP({ ...p, returnToSender: { ...p.returnToSender, approvalReference: e.target.value.trim() ? e.target.value : null } })} /></Field>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
        <Field label="Describe this change (kept in the policy history)" htmlFor={id("note")}><Textarea id={id("note")} value={note} onChange={(e) => setNote(e.target.value)} required minLength={5} maxLength={500} /></Field>
        <Field label="Takes effect (blank = now)" htmlFor={id("eff")}><Input id={id("eff")} type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} /></Field>
      </div>
      <ActionError message={error} />
      {saved && <Alert tone="success" live>New policy version saved.</Alert>}
      <Button type="submit" disabled={note.trim().length < 5}>Save as new version</Button>
    </form>
  );
}

export default function PoliciesPage() {
  const view = useAdmin<CentrePolicies[]>("/policies");
  return (
    <AdminFrame title="Centre policies" description="Versioned, centre-owned rules. Changes never apply retroactively and every version is kept." permission="admin.policy.edit">
      {() => view.loading && !view.data ? <Loading /> : view.error ? <Alert tone="danger" live>{view.error}</Alert> : (
        <div className="space-y-8">
          {(view.data ?? []).map((item) => (
            <section key={item.centreId} aria-labelledby={`pol-${item.centreId}`} className="space-y-4 rounded-xl bg-surface p-4">
              <div>
                <h2 id={`pol-${item.centreId}`} className="text-lg font-semibold">{item.centreName}</h2>
                <p className="text-sm text-muted">In force: {item.effective.version ? `version ${item.effective.version} since ${fmtDate(item.effective.effectiveFrom)}` : item.enforcedFields ? "nothing yet — no policy has been saved, so no collection deadline or return rule applies. The form below shows suggested starting values only." : "safe defaults (no version saved yet; values pending institutional approval)"}</p>
              </div>
              {item.enforcedFields && (
                <Alert tone="info">This deployment applies the {item.enforcedFields.map((f) => FIELD_LABEL[f] ?? f).join(", ")} settings. Identification, proxy, size, capacity and category rules are saved in the version history but not yet enforced at the counter.</Alert>
              )}
              <Editor key={item.history[0]?.id ?? "default"} item={item} onSaved={view.reload} />
              <DataTable caption="Version history" columns={["Version", "Effective from", "Change", "Saved"]} rows={item.history.map((v) => [v.version, fmtDate(v.effectiveFrom), v.changeNote, fmtDate(v.createdAt)])} empty="No versions saved yet." />
            </section>
          ))}
        </div>
      )}
    </AdminFrame>
  );
}
