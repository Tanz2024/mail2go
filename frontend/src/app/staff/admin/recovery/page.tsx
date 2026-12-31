"use client";

import { terms } from "@/lib/organization";
import { useCallback, useEffect, useState } from "react";
import { ActionError, AdminFrame, fmtDate, Loading } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { decideRecovery, listRecoveryRequests, type RecoveryRequest } from "@/lib/services/identity-client";

/**
 * Staff account recovery (Mail2Go ID). You only see requests you're allowed to decide: not your own,
 * and only for people whose permissions you hold yourself. The server re-checks all of it.
 */
export default function RecoveryRequestsPage() {
  const [rows, setRows] = useState<RecoveryRequest[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await listRecoveryRequests();
    if (r.ok) setRows(r.value);
    else { setRows([]); setError(r.error.code === "NOT_FOUND" ? terms("Account recovery is part of Mail2Go ID, which isn't switched on yet.") : r.error.message); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load
  useEffect(() => { void load(); }, [load]);

  async function decide(row: RecoveryRequest, approve: boolean) {
    const question = approve
      ? `Approve recovery for ${row.email}? Only do this after confirming their identity in person or by a trusted channel. All of their passkeys and sessions will be removed and a recovery link emailed to them.`
      : `Decline the recovery request from ${row.email}?`;
    if (!window.confirm(question)) return;
    setBusy(row.id); setNotice(null); setError(null);
    const r = await decideRecovery(row.id, approve);
    setBusy(null);
    if (!r.ok) return setError(r.error.message);
    setNotice(`${row.email}: recovery ${approve ? "approved — a recovery link has been emailed" : "declined"}.`);
    void load();
  }

  return (
    <AdminFrame title="Account recovery" description="Staff who lost access to their passkeys. Confirm who they are before approving: approval lets them sign in again from their work mailbox." permission="admin.staff.manage">
      {() => (
        <>
          {notice && <Alert tone="success" live className="mb-3">{notice}</Alert>}
          <ActionError message={error} />
          {!rows ? <Loading /> : (
            <section aria-label="Pending recovery requests" className="space-y-3">
              {!rows.length && <p className="rounded-xl bg-surface p-4 text-sm text-muted">No pending recovery requests.</p>}
              {rows.map((r) => (
                <article key={r.id} className="rounded-xl bg-surface p-4">
                  <h2 className="font-semibold">{r.name ?? "—"}</h2>
                  <p className="break-all text-sm">{r.email}</p>
                  <p className="mb-3 text-xs text-muted">Requested {fmtDate(r.requestedAt)}</p>
                  <div className="flex gap-2">
                    <Button type="button" disabled={busy === r.id} onClick={() => void decide(r, true)}>Approve</Button>
                    <Button type="button" variant="secondary" disabled={busy === r.id} onClick={() => void decide(r, false)}>Decline</Button>
                  </div>
                </article>
              ))}
            </section>
          )}
        </>
      )}
    </AdminFrame>
  );
}
