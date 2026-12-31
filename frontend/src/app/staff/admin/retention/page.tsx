"use client";

import { terms } from "@/lib/organization";
import { useState } from "react";
import type { LegalHold, RetentionPolicy, RetentionPreviewRow } from "@/lib/domain/retention";
import { adminRequest } from "@/lib/services/api-client";
import { hasPermission } from "@/lib/services/use-admin-access";
import { ActionError, AdminFrame, DataTable, fmtDate, Loading, useAdmin } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";

type Counts = Record<string, number>;
interface View { purgeEnabled: boolean; purgeDisabledReason: string; deletionMode?: "off" | "manual" | "automatic"; plan?: Counts | null; preview: RetentionPreviewRow[]; policies: RetentionPolicy[]; holds: LegalHold[] }
interface Person { userId: string; role: "member" | "staff"; closedParcels: number; blockedBy: string[] }
const LABEL: Record<string, string> = { collections: "Collected parcels", returns: "Returned parcels", notifications: "Notifications", email_outbox: "Sent email", operational_audit: "Parcel history", security_audit: "Security log" };
const label = (category: string) => LABEL[category] ?? category.replace(/_/g, " ");
const STATUS: Record<RetentionPreviewRow["status"], string> = { not_configured: "Not configured — kept", configured_pending_approval: "Period set, no approval reference", approved_preview_only: "Approved", never_deletable: "Always kept" };

export default function RetentionPage() {
  const view = useAdmin<View>("/retention");
  const [error, setError] = useState<string | null>(null);
  const [hold, setHold] = useState({ scopeType: "parcel", scopeId: "", reason: "" });
  const [edit, setEdit] = useState({ category: "collections", days: "", ref: "" });

  async function run(path: string, method: "POST" | "PUT", body: unknown) {
    setError(null);
    const r = await adminRequest(path, { method, body });
    if (!r.ok) return setError(r.error.message);
    view.reload();
  }

  return (
    <AdminFrame title="Retention & legal holds" description={terms("How long records are kept, what must be kept longer, and permanent deletion. Everything is kept until you set a period.")} permission="retention.view">
      {(access) => view.loading && !view.data ? <Loading /> : view.error ? <Alert tone="danger" live>{view.error}</Alert> : view.data && (
        <div className="space-y-5">
          {!view.data.purgeEnabled && <Alert tone="info" title="Deletion is disabled">{view.data.purgeDisabledReason}</Alert>}
          {view.data.deletionMode === "automatic" && <Alert tone="warning" title="Automatic deletion is on">Records past an approved period are deleted every hour, unless a hold covers them.</Alert>}
          <ActionError message={error} />
          <DataTable caption="Retention preview (your centres)" columns={["Category", "Status", "Period", "Records", "Past period", "Held", "Would be eligible", "Oldest"]} rows={view.data.preview.map((r) => [label(r.category), STATUS[r.status], r.retentionDays ? `${r.retentionDays} days` : "—", r.total, r.pastPeriod, r.protectedByHold, r.eligible, fmtDate(r.oldest)])} />
          {access.grants.some((g) => g.permission === "retention.manage" && g.scopeType === "university") && (
            <form className="flex flex-wrap items-end gap-2 rounded-xl border border-line p-3" onSubmit={(e) => { e.preventDefault(); void run(`/retention/${edit.category}`, "PUT", { retentionDays: edit.days ? Number(edit.days) : null, approvalReference: edit.ref || null }); }}>
              <Field label="Category" htmlFor="r-cat"><Select id="r-cat" value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>{view.data.preview.filter((r) => r.category !== "security_audit").map((r) => <option key={r.category} value={r.category}>{label(r.category)}</option>)}</Select></Field>
              <Field label="Days (blank = not configured)" htmlFor="r-days"><Input id="r-days" type="number" min={30} max={3650} value={edit.days} onChange={(e) => setEdit({ ...edit, days: e.target.value })} /></Field>
              <Field label="Approval reference" htmlFor="r-ref"><Input id="r-ref" value={edit.ref} onChange={(e) => setEdit({ ...edit, ref: e.target.value })} /></Field>
              <Button type="submit" variant="secondary">Save retention setting</Button>
            </form>
          )}
          {view.data.plan && <DeleteOldRecords key={JSON.stringify(view.data.plan)} plan={view.data.plan} onDone={view.reload} />}
          {view.data.plan && <ErasePerson onDone={view.reload} />}
          <section aria-labelledby="holds-h" className="space-y-3">
            <h2 id="holds-h" className="text-lg font-semibold">Legal and institutional holds</h2>
            <DataTable caption="Holds" columns={["Scope", "Reason", "Placed", "Released", ""]} rows={view.data.holds.map((h) => [`${h.scopeType}: ${h.scopeId}`, h.reason, fmtDate(h.createdAt), fmtDate(h.releasedAt), !h.releasedAt && hasPermission(access, "legal_hold.manage") ? <Button key="r" size="sm" variant="ghost" onClick={() => void run(`/legal-holds/${h.id}/release`, "POST", {})}>Release</Button> : ""])} empty="No holds." />
            {hasPermission(access, "legal_hold.manage") && (
              <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run("/legal-holds", "POST", hold).then(() => setHold({ ...hold, scopeId: "", reason: "" })); }}>
                <Field label="Scope" htmlFor="h-type"><Select id="h-type" value={hold.scopeType} onChange={(e) => setHold({ ...hold, scopeType: e.target.value })}><option value="parcel">Parcel id</option><option value="student">{terms("Student id")}</option><option value="centre">Centre id</option></Select></Field>
                <Field label="Id" htmlFor="h-id"><Input id="h-id" value={hold.scopeId} onChange={(e) => setHold({ ...hold, scopeId: e.target.value })} required /></Field>
                <Field label="Reason" htmlFor="h-reason"><Input id="h-reason" value={hold.reason} onChange={(e) => setHold({ ...hold, reason: e.target.value })} required minLength={5} /></Field>
                <Button type="submit" variant="secondary">Place hold</Button>
              </form>
            )}
          </section>
        </div>
      )}
    </AdminFrame>
  );
}

function DeleteOldRecords({ plan, onDone }: { plan: Counts; onDone: () => void }) {
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const total = Object.values(plan).reduce((a, b) => a + b, 0);
  return (
    <section aria-labelledby="delete-h" className="space-y-3 rounded-xl border border-line p-4">
      <h2 id="delete-h" className="text-lg font-semibold">Delete old records</h2>
      <p className="text-sm text-muted">Everything past its approved period, at every site. Parcels still waiting and records under a hold are not included.</p>
      <ActionError message={error} />
      {total === 0 ? <p className="text-sm">Nothing to delete.</p> : (
        <form className="space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true); setError(null);
          const r = await adminRequest("/retention/purge", { method: "POST", body: { confirm, expected: plan } });
          setBusy(false);
          if (!r.ok) setError(r.error.message);
          else onDone();
        }}>
          <ul className="text-sm">{Object.entries(plan).filter(([, n]) => n > 0).map(([category, n]) => <li key={category}>{label(category)}: <strong>{n}</strong></li>)}</ul>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Type DELETE to confirm" htmlFor="d-confirm"><Input id="d-confirm" value={confirm} autoComplete="off" onChange={(e) => setConfirm(e.target.value)} /></Field>
            <Button type="submit" variant="danger" disabled={confirm !== "DELETE" || busy}>Delete permanently</Button>
          </div>
        </form>
      )}
    </section>
  );
}

function ErasePerson({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [person, setPerson] = useState<Person | null>(null);
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const reset = (value: string) => { setEmail(value); setPerson(null); setConfirm(""); setError(null); setDone(false); };
  return (
    <section aria-labelledby="erase-h" className="space-y-3 rounded-xl border border-line p-4">
      <h2 id="erase-h" className="text-lg font-semibold">Erase one person&apos;s data</h2>
      <p className="text-sm text-muted">Removes their account, contact details, messages and claims, and takes their name off parcels they collected. Check first that the request really comes from them.</p>
      <ActionError message={error} />
      {done && <Alert tone="success" live>Erased. Backups made before now still contain this person until they are replaced.</Alert>}
      <form className="flex flex-wrap items-end gap-2" onSubmit={async (e) => {
        e.preventDefault();
        setError(null); setDone(false);
        const r = await adminRequest<Person>("/erasure/preview", { method: "POST", body: { email } });
        if (r.ok) setPerson(r.value); else setError(r.error.message);
      }}>
        <Field label="Email address" htmlFor="e-email"><Input id="e-email" type="email" value={email} autoComplete="off" required onChange={(e) => reset(e.target.value)} /></Field>
        <Button type="submit" variant="secondary">Check</Button>
      </form>
      {person && (person.blockedBy.length > 0 ? (
        <Alert tone="warning" live title="This person can't be erased yet."><ul>{person.blockedBy.map((b) => <li key={b}>{b}</li>)}</ul></Alert>
      ) : (
        <form className="flex flex-wrap items-end gap-2" onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          const r = await adminRequest("/erasure", { method: "POST", body: { email, userId: person.userId, confirm } });
          if (!r.ok) return setError(r.error.message);
          reset(""); setDone(true); onDone();
        }}>
          <p className="w-full text-sm">One {person.role === "staff" ? "former staff member" : "person"}, {person.closedParcels} closed parcel(s). This can&apos;t be undone.</p>
          <Field label="Type ERASE to confirm" htmlFor="e-confirm"><Input id="e-confirm" value={confirm} autoComplete="off" onChange={(e) => setConfirm(e.target.value)} /></Field>
          <Button type="submit" variant="danger" disabled={confirm !== "ERASE"}>Erase permanently</Button>
        </form>
      ))}
    </section>
  );
}
