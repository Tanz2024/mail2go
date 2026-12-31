"use client";

import { terms } from "@/lib/organization";
import { useState } from "react";
import { ActionError, AdminFrame, fmtDate, Loading, useAdmin } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Select } from "@/components/ui/form";
import { decideStaffAccessRequest, type AdminAccess, type StaffAccessRequest } from "@/lib/services/api-client";
import { confirmWithPasskey } from "@/lib/services/identity-client";

const GRANTABLE = [
  { id: "audit.view", label: "View audit log" },
  { id: "admin.storage.manage", label: "Manage storage" },
  { id: "admin.identity.manage", label: "Manage accounts" },
  { id: "admin.staff.manage", label: "Approve and revoke staff" },
] as const;

/** Approve with an explicit centre, role and only permissions the approver holds; the server re-checks all of it. */
function Decide({ request, access, onDone }: { request: StaffAccessRequest; access: AdminAccess; onDone: (message: string | null, error: string | null) => void }) {
  const centres = access.centres.filter((c) => access.permissions["admin.staff.manage"]?.includes(c.id));
  const [centreId, setCentreId] = useState(centres[0]?.id ?? "");
  const [role, setRole] = useState<"counter_staff" | "supervisor">("counter_staff");
  const [permissions, setPermissions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const grantable = GRANTABLE.filter((p) => access.permissions[p.id]?.includes(centreId));
  const send = async (approve: boolean) => {
    if (!approve && !window.confirm(`Reject the access request from ${request.email}?`)) return;
    setBusy(true);
    const decide = () => decideStaffAccessRequest(request.id, approve ? { approve: true, centreId, role, permissions } : { approve: false });
    let r = await decide();
    // Mail2Go ID: approvals need a recent passkey check — ask for it, then retry once.
    if (!r.ok && (r.error.code as string) === "REAUTH_REQUIRED") {
      const confirmed = await confirmWithPasskey();
      r = confirmed.ok ? await decide() : { ok: false, error: confirmed.error };
    }
    setBusy(false);
    onDone(r.ok ? `${request.email} ${approve ? "approved" : "rejected"}.` : null, r.ok ? null : r.error.message);
  };
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Centre" htmlFor={`centre-${request.id}`}><Select id={`centre-${request.id}`} value={centreId} onChange={(e) => { setCentreId(e.target.value); setPermissions([]); }}>{centres.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <Field label="Role" htmlFor={`role-${request.id}`}><Select id={`role-${request.id}`} value={role} onChange={(e) => setRole(e.target.value as typeof role)}><option value="counter_staff">Counter staff</option><option value="supervisor">Supervisor</option></Select></Field>
      <fieldset className="sm:col-span-2"><legend className="mb-2 text-sm font-medium">Extra permissions (optional)</legend>
        <div className="flex flex-wrap gap-4">{grantable.map((p) => <Checkbox key={p.id} id={`${request.id}-${p.id}`} label={p.label} checked={permissions.includes(p.id)} onChange={(on) => setPermissions((cur) => (on ? [...cur, p.id] : cur.filter((x) => x !== p.id)))} />)}</div>
      </fieldset>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="button" disabled={busy || !centreId} onClick={() => void send(true)}>Approve</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void send(false)}>Reject</Button>
      </div>
    </div>
  );
}

export default function StaffAccessPage() {
  const { data, error, loading, reload } = useAdmin<StaffAccessRequest[]>("/staff-requests");
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  return (
    <AdminFrame title="Staff access requests" description={terms("People who signed in with a university staff account and asked for access. Nothing is granted until you approve a centre and role.")} permission="admin.staff.manage">
      {(access) => (
        <>
          {notice && <Alert tone="success" live className="mb-3">{notice}</Alert>}
          <ActionError message={actionError ?? error} />
          {loading && !data ? <Loading /> : (
            // One card per request: the decision form needs the full width on a phone.
            <section aria-label="Pending staff access requests" className="space-y-3">
              {!data?.length && <p className="rounded-xl bg-surface p-4 text-sm text-muted">No pending requests.</p>}
              {(data ?? []).map((r) => (
                <article key={r.id} className="rounded-xl bg-surface p-4">
                  <h2 className="font-semibold">{r.name ?? "—"}</h2>
                  <p className="break-all text-sm">{r.email}</p>
                  <p className="mb-3 text-xs text-muted">Requested {fmtDate(r.createdAt)}</p>
                  <Decide request={r} access={access} onDone={(m, e) => { setNotice(m); setActionError(e); reload(); }} />
                </article>
              ))}
            </section>
          )}
        </>
      )}
    </AdminFrame>
  );
}
