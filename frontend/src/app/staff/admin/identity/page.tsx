"use client";

import { terms } from "@/lib/organization";
import { useMemo, useState } from "react";
import { PERMISSIONS } from "@/lib/domain/permissions";
import { adminRequest } from "@/lib/services/api-client";
import { hasPermission } from "@/lib/services/use-admin-access";
import { ActionError, AdminFrame, DataTable, Loading, useAdmin } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";

interface Account { id: string; role: string; subjectId: string; email: string; disabled: boolean; links: { issuer: string; subject: string; source: string }[]; memberships: { campusId: string; centreId: string | null; role: string; source: string }[]; grants: { id: string; permission: string; scopeType: string; scopeId: string; source: string }[] }

export default function IdentityPage() {
  const view = useAdmin<Account[]>("/identity/accounts");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [feed, setFeed] = useState("");
  const [grant, setGrant] = useState({ accountId: "", permission: "analytics.view", scopeType: "centre", scopeId: "" });
  const rows = useMemo(() => (view.data ?? []).filter((a) => !q || `${a.email} ${a.subjectId}`.toLowerCase().includes(q.toLowerCase())).slice(0, 100), [view.data, q]);

  async function run(path: string, body: unknown, done: string) {
    setError(null);
    setNotice(null);
    const r = await adminRequest<unknown>(path, { method: "POST", body });
    if (!r.ok) return setError(r.error.message);
    setNotice(typeof r.value === "object" && r.value && "created" in r.value ? `${done} ${JSON.stringify(r.value)}` : done);
    view.reload();
  }

  return (
    <AdminFrame title="Identity & access" description="Accounts, institutional identity links, memberships and explicit permission grants. Email addresses never grant access by themselves." permission="admin.identity.manage">
      {(access) => (
        <div className="space-y-5">
          <Alert tone="warning" title="Institutional SSO is disabled by default">{terms("No university identity provider, directory or client credentials are configured or assumed. Use synthetic provider fixtures for testing until formal authorisation exists.")}</Alert>
          <ActionError message={error} />
          {notice && <Alert tone="success" live>{notice}</Alert>}
          <div className="w-72"><Field label="Search accounts" htmlFor="id-q"><Input id="id-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} /></Field></div>
          {view.loading && !view.data ? <Loading /> : view.error ? <Alert tone="danger" live>{view.error}</Alert> : (
            <DataTable caption={`Accounts (${rows.length} shown)`} columns={["Account", "Status", "Identity links", "Memberships", "Grants", ""]} rows={rows.map((a) => [
              <span key="a"><span className="font-medium">{a.email}</span><br /><span className="text-xs text-muted">{a.role} · {a.subjectId}</span></span>,
              a.disabled ? "Deactivated" : "Active",
              a.links.map((l) => `${l.subject} @ ${new URL(l.issuer).host}`).join(", ") || "—",
              a.memberships.map((m) => `${m.role}: ${m.centreId ?? m.campusId}`).join(", ") || "None",
              a.grants.map((g) => <span key={g.id} className="mr-1 inline-flex items-center gap-1 text-xs">{g.permission}@{g.scopeId}{hasPermission(access, "admin.staff.manage") && <button type="button" className="min-h-11 px-1 text-brand underline" onClick={() => void run(`/permissions/${g.id}/revoke`, {}, "Grant revoked.")} aria-label={`Revoke ${g.permission} from ${a.email}`}>revoke</button>}</span>),
              a.id === access.accountId ? "You" : a.disabled ? <Button key="x" size="sm" variant="ghost" onClick={() => void run(`/identity/accounts/${a.id}/activate`, {}, "Account reactivated (memberships must be re-provisioned).")}>Reactivate</Button> : <Button key="x" size="sm" variant="ghost" onClick={() => { const reason = window.prompt("Reason for deactivation:"); if (reason) void run(`/identity/accounts/${a.id}/deactivate`, { reason }, "Account deactivated; sessions ended."); }}>Deactivate</Button>,
            ])} />
          )}
          {hasPermission(access, "admin.staff.manage") && (
            <form className="grid gap-2 rounded-xl border border-line p-3 sm:grid-cols-5 sm:items-end" onSubmit={(e) => { e.preventDefault(); void run("/permissions", grant, "Permission granted."); }}>
              <Field label="Staff account" htmlFor="g-acct"><Select id="g-acct" value={grant.accountId} onChange={(e) => setGrant({ ...grant, accountId: e.target.value })} required><option value="">Choose…</option>{(view.data ?? []).filter((a) => a.role === "staff" && !a.disabled && a.id !== access.accountId).map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}</Select></Field>
              <Field label="Permission" htmlFor="g-perm"><Select id="g-perm" value={grant.permission} onChange={(e) => setGrant({ ...grant, permission: e.target.value })}>{PERMISSIONS.map((p) => <option key={p}>{p}</option>)}</Select></Field>
              <Field label="Scope" htmlFor="g-scope"><Select id="g-scope" value={grant.scopeType} onChange={(e) => setGrant({ ...grant, scopeType: e.target.value, scopeId: "" })}><option value="centre">Centre</option><option value="campus">{terms("Campus")}</option><option value="university">{terms("University")}</option></Select></Field>
              <Field label="Scope id" htmlFor="g-sid"><Select id="g-sid" value={grant.scopeId} onChange={(e) => setGrant({ ...grant, scopeId: e.target.value })} required><option value="">Choose…</option>{(grant.scopeType === "centre" ? access.centres : grant.scopeType === "campus" ? access.campuses : [{ id: access.grants.find((g) => g.scopeType === "university")?.scopeId ?? "", name: terms("University") }]).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
              <Button type="submit" variant="secondary">Grant</Button>
            </form>
          )}
          <section aria-labelledby="sync-h" className="space-y-2">
            <h2 id="sync-h" className="text-lg font-semibold">Directory reconciliation (approved source only)</h2>
            <p className="text-sm text-muted">Paste a JSON array of directory records (issuer, subject, email, displayName, kind, status, campusId, …). Accounts whose email already exists are reported as conflicts, never merged.</p>
            <Field label="Directory records (JSON)" htmlFor="sync-json"><Textarea id="sync-json" value={feed} onChange={(e) => setFeed(e.target.value)} className="min-h-32 font-mono text-xs" /></Field>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={!feed.trim()} onClick={() => { try { void run("/identity/sync", { source: "synthetic-directory", mode: "incremental", records: JSON.parse(feed) }, "Sync complete:"); } catch { setError("That isn't valid JSON."); } }}>Run incremental sync</Button>
            </div>
          </section>
        </div>
      )}
    </AdminFrame>
  );
}
