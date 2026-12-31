"use client";

import { useState } from "react";
import type { ReturnCase, UnclaimedItem } from "@/lib/domain/unclaimed";
import { STATUS_LABEL } from "@/lib/domain/format";
import { adminRequest } from "@/lib/services/api-client";
import { hasPermission } from "@/lib/services/use-admin-access";
import { ActionError, AdminFrame, DataTable, fmtDate, Loading, Stat, useAdmin } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/** The PostgreSQL API leaves deadline fields empty when a centre has no saved policy (no deadline is assumed). */
type Item = Omit<UnclaimedItem, "openDaysInStorage" | "deadline"> & { openDaysInStorage: number | null; deadline: string | null; policyMissing?: boolean };
interface View { items: Item[]; returns: (ReturnCase & { trackingNumber?: string })[]; summary: { waiting: number; overdue: number; escalated: number; openReturns: number }; remindersBy?: "worker"; policyMissingCentres?: string[] }

const RETURN_LABEL: Record<ReturnCase["status"], string> = { review: "Under review", authorized: "Authorised — awaiting courier", returned: "Returned", cancelled: "Cancelled" };

export default function UnclaimedPage() {
  const view = useAdmin<View>("/unclaimed");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** Prompts are deliberate: each step records a reason or reference in the audit trail. */
  async function act(path: string, body: unknown, done: string) {
    setError(null);
    setNotice(null);
    const r = await adminRequest(path, { method: "POST", body });
    if (!r.ok) return setError(r.error.message);
    setNotice(done);
    view.reload();
  }
  const ask = (q: string) => window.prompt(q)?.trim() ?? "";

  return (
    <AdminFrame title="Unclaimed parcels & returns" description="Overdue parcels, reminders, escalations and the return-to-sender workflow. Nothing is returned or disposed of automatically." permission="unclaimed.manage">
      {(access) => (
        <div className="space-y-5">
          <ActionError message={error} />
          {notice && <Alert tone="success" live>{notice}</Alert>}
          {view.loading && !view.data ? <Loading /> : view.error ? <Alert tone="danger" live>{view.error}</Alert> : view.data && (
            <>
              <section aria-label="Summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Stat label="Waiting" value={view.data.summary.waiting} />
                <Stat label="Past deadline" value={view.data.summary.overdue} />
                <Stat label="Escalated" value={view.data.summary.escalated} />
                <Stat label="Open return cases" value={view.data.summary.openReturns} />
              </section>
              {!!view.data.policyMissingCentres?.length && (
                <Alert tone="warning">No collection policy is saved for {view.data.policyMissingCentres.map((c) => access.centres.find((x) => x.id === c)?.name ?? c).join(", ")}. Parcels there have no deadline and cannot be returned for being uncollected until an administrator records the approved holding period under Centre policies.</Alert>
              )}
              {view.data.remindersBy === "worker" ? (
                <p className="text-sm text-muted">Collection reminders are sent automatically by the mail worker when they are enabled for this deployment.</p>
              ) : <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={async () => {
                  setError(null);
                  const r = await adminRequest<{ reminders: number; escalations: number }>("/unclaimed/sweep", { method: "POST" });
                  if (!r.ok) return setError(r.error.message);
                  setNotice(`Sweep complete: ${r.value.reminders} reminders, ${r.value.escalations} escalations (repeat runs never duplicate).`);
                  view.reload();
                }}>Run reminder sweep now</Button>
              </div>}
              <DataTable
                caption="Waiting parcels (longest first)"
                columns={["Tracking", "Status", "Open days stored", "Collect by", "Reminders", "Flags", "Action"]}
                rows={view.data.items.map((i) => [
                  <span key="t" className="font-mono">{i.trackingNumber}</span>,
                  STATUS_LABEL[i.status],
                  i.openDaysInStorage === null ? `— (${i.calendarDaysInStorage} calendar)` : `${i.openDaysInStorage} (${i.calendarDaysInStorage} calendar)`,
                  i.deadline ? fmtDate(i.deadline) : "No policy",
                  i.remindersSent,
                  [i.overdue && "Past deadline", i.escalated && "Escalated", i.policyMissing && "No policy", !i.hasRecipient && "Unmatched", i.returnCase && RETURN_LABEL[i.returnCase.status]].filter(Boolean).join(" · ") || "—",
                  i.returnCase ? "—" : i.overdue ? <Button key="r" size="sm" variant="secondary" onClick={() => { const reason = ask("Reason for return review (recorded in the audit trail):"); if (reason) void act("/returns", { parcelId: i.parcelId, reason }, "Return review opened."); }}>Open return review</Button> : "—",
                ])}
                empty="No parcels are waiting."
              />
              <DataTable
                caption="Return cases"
                columns={["Opened", "Tracking", "Status", "Reason", "Approval reference", "Actions"]}
                rows={view.data.returns.map((c) => [
                  fmtDate(c.requestedAt),
                  <span key="t" className="font-mono">{c.trackingNumber ?? "—"}</span>,
                  RETURN_LABEL[c.status],
                  c.reason,
                  c.approvalReference ?? "—",
                  <div key="a" className="flex flex-wrap gap-1.5">
                    {c.status === "review" && c.requestedBy === access.accountId && <span className="text-sm text-muted">Needs a second person to authorise</span>}
                    {c.status === "review" && c.requestedBy !== access.accountId && hasPermission(access, "return.authorize") && <Button size="sm" variant="secondary" onClick={() => void act(`/returns/${c.id}/authorize`, { note: ask("Optional note for the authorisation:") }, "Return authorised.")}>Authorise (2nd person)</Button>}
                    {c.status === "authorized" && <Button size="sm" variant="secondary" onClick={() => { const ref = ask("Courier's return reference (after the parcel physically leaves):"); if (ref) void act(`/returns/${c.id}/complete`, { carrierReference: ref }, "Return recorded; shelf freed."); }}>Record return</Button>}
                    {(c.status === "review" || c.status === "authorized") && <Button size="sm" variant="ghost" onClick={() => { const reason = ask("Why cancel this return case?"); if (reason) void act(`/returns/${c.id}/cancel`, { reason }, "Return case cancelled."); }}>Cancel</Button>}
                  </div>,
                ])}
                empty="No return cases."
              />
              <p className="text-sm text-muted">Returns need: a review request, authorisation by a different authorised person under a centre policy that records an institutional approval reference, then a staff member recording the courier reference when the parcel physically leaves.</p>
            </>
          )}
        </div>
      )}
    </AdminFrame>
  );
}
