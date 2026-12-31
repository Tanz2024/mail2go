import { z } from "zod";
import { PERMISSIONS } from "../../frontend/src/lib/domain/permissions";
import type { DemoData, Staff, Student } from "../../frontend/src/lib/types";
import type { Store } from "./store";

/**
 * Institutional directory reconciliation.
 *
 * Records come from an approved authoritative source (an export, an API, or —
 * here — synthetic fixtures). Each record carries the provider issuer and
 * subject, so identity links are explicit rather than inferred from email.
 *
 * Rules:
 * - Enrolment/employment status, role, campus, centre and permissions come only
 *   from the record, never from an email domain.
 * - A record whose email belongs to an existing, differently linked or unlinked
 *   account is reported as a conflict and not applied (no automatic merging).
 * - "inactive" records, and (in full mode) source-owned accounts missing from the
 *   feed, are deprovisioned immediately: sessions, memberships and grants revoked.
 */

export const directoryRecordSchema = z.object({
  issuer: z.string().url().max(300),
  subject: z.string().min(1).max(255),
  email: z.string().email().max(200),
  displayName: z.string().min(1).max(160),
  kind: z.enum(["student", "staff"]),
  status: z.enum(["active", "inactive"]),
  campusId: z.string().min(1),
  studentNumber: z.string().regex(/^\d{6,14}$/).optional(),
  centreId: z.string().min(1).optional(),
  staffRole: z.enum(["parcel_officer", "supervisor"]).optional(),
  permissions: z.array(z.object({ permission: z.enum(PERMISSIONS), scopeType: z.enum(["university", "campus", "centre"]), scopeId: z.string().min(1) })).max(50).optional(),
});
export type DirectoryRecord = z.infer<typeof directoryRecordSchema>;

export interface SyncReport {
  source: string;
  mode: "incremental" | "full";
  created: string[];
  updated: string[];
  deprovisioned: string[];
  conflicts: { subject: string; reason: string }[];
  rejected: { index: number; reason: string }[];
}

export function syncDirectory(store: Store, input: unknown[], opts: { source: string; mode: "incremental" | "full"; actorId: string; requestId?: string }): SyncReport {
  const report: SyncReport = { source: opts.source, mode: opts.mode, created: [], updated: [], deprovisioned: [], conflicts: [], rejected: [] };
  const inst = store.institution;
  const event = (action: string, detail: string, accountId?: string, centreId?: string | null) => inst.recordEvent({ action, actorId: opts.actorId, accountId, centreId: centreId ?? null, detail, requestId: opts.requestId });

  store.transaction(() => {
    const data: DemoData = store.read();
    const seen = new Set<string>();
    const issuers = new Set<string>();

    input.forEach((raw, index) => {
      const parsed = directoryRecordSchema.safeParse(raw);
      if (!parsed.success) return void report.rejected.push({ index, reason: parsed.error.issues[0]?.message ?? "Invalid record." });
      const r = parsed.data;
      issuers.add(r.issuer);
      const campus = data.campuses.find((c) => c.id === r.campusId);
      if (!campus) return void report.rejected.push({ index, reason: "Unknown campus." });
      if (r.kind === "staff") {
        const centre = data.centres.find((c) => c.id === r.centreId);
        if (!centre || centre.campusId !== r.campusId) return void report.rejected.push({ index, reason: "Staff records need a centre on their campus." });
      }
      if (r.kind === "student" && !r.studentNumber) return void report.rejected.push({ index, reason: "Student records need a student number." });
      for (const p of r.permissions ?? []) {
        if (r.kind !== "staff") return void report.rejected.push({ index, reason: "Only staff can hold permissions." });
        const scopeOk = p.scopeType === "university" ? p.scopeId === data.university.id : p.scopeType === "campus" ? data.campuses.some((c) => c.id === p.scopeId) : data.centres.some((c) => c.id === p.scopeId);
        if (!scopeOk) return void report.rejected.push({ index, reason: "Permission scope doesn't exist." });
      }
      if (report.rejected.some((x) => x.index === index)) return;
      seen.add(`${r.issuer}\u0000${r.subject}`);

      const link = inst.findLink(r.issuer, r.subject);
      let account = link ? store.account(link.accountId) : null;
      if (!account) {
        const clash = store.accountByEmail(r.email);
        if (clash) return void report.conflicts.push({ subject: r.subject, reason: "An existing account already uses this email. Link it explicitly after verifying it's the same person." });
        if (r.status === "inactive") return;
        const subjectId = r.kind === "student" ? `stu-${r.subject.replace(/[^A-Za-z0-9]/g, "").slice(0, 40)}` : `staff-${r.subject.replace(/[^A-Za-z0-9]/g, "").slice(0, 40)}`;
        if (data.students.some((s) => s.id === subjectId) || data.staff.some((s) => s.id === subjectId)) return void report.conflicts.push({ subject: r.subject, reason: "A domain record with this id already exists." });
        account = { ...store.createAccount({ email: r.email, role: r.kind, subjectId }), disabled: false };
        const linked = inst.createLink({ issuer: r.issuer, subject: r.subject, accountId: account.id, linkedBy: opts.actorId, source: opts.source });
        if (!linked.ok) return void report.conflicts.push({ subject: r.subject, reason: linked.reason });
        report.created.push(account.id);
        event("identity.provisioned", `Provisioned ${r.kind} from ${opts.source}`, account.id, r.centreId);
      }
      if (account.role !== r.kind) return void report.conflicts.push({ subject: r.subject, reason: "The directory role differs from the linked account's role. Resolve manually." });

      if (r.status === "inactive") {
        if (!account.disabled || inst.memberships(account.id).length) {
          store.deactivateAccount(account.id, opts.actorId);
          report.deprovisioned.push(account.id);
          event("identity.deprovisioned", `Deprovisioned by ${opts.source} (inactive)`, account.id);
        }
        return;
      }
      if (account.disabled) {
        store.activateAccount(account.id);
        event("identity.reactivated", `Reactivated by ${opts.source}`, account.id);
      }

      // Domain record (name, number, campus; staff centre and role).
      if (r.kind === "student") {
        const existing = data.students.find((s) => s.id === account!.subjectId);
        const next: Student = { ...(existing ?? { id: account.subjectId, preferredName: r.displayName.split(" ")[0] }), studentNumber: r.studentNumber!, name: r.displayName, email: r.email, universityId: data.university.id, campusId: r.campusId } as Student;
        if (existing) Object.assign(existing, next);
        else data.students.push(next);
      } else {
        const existing = data.staff.find((s) => s.id === account!.subjectId);
        const next: Staff = { id: account.subjectId, name: r.displayName, role: r.staffRole ?? "parcel_officer", collectionCentreId: r.centreId!, universityId: data.university.id, campusId: r.campusId };
        if (existing) Object.assign(existing, next);
        else data.staff.push(next);
      }

      // Membership: exactly one active membership matching the record.
      const want = { campusId: r.campusId, centreId: r.kind === "staff" ? r.centreId! : null };
      const active = inst.memberships(account.id);
      let changed = false;
      for (const m of active) {
        if (m.campusId !== want.campusId || m.centreId !== want.centreId || m.role !== r.kind) {
          inst.revokeMembership(m.id, opts.actorId);
          event("identity.membership_revoked", `Membership ${m.campusId}${m.centreId ? `/${m.centreId}` : ""} revoked by ${opts.source}`, account.id, m.centreId);
          changed = true;
        }
      }
      if (!inst.memberships(account.id).length) {
        inst.addMembership({ accountId: account.id, ...want, role: r.kind, source: opts.source });
        event("identity.membership_added", `Membership ${want.campusId}${want.centreId ? `/${want.centreId}` : ""} from ${opts.source}`, account.id, want.centreId);
        changed = true;
      }
      // A centre move must end existing sessions (old-centre authority goes immediately).
      if (changed && active.length) store.revokeSessions(account.id);

      // Directory-sourced grants are reconciled; admin-granted ones are left alone.
      const wanted = new Set((r.permissions ?? []).map((p) => `${p.permission}|${p.scopeType}|${p.scopeId}`));
      for (const g of inst.grants(account.id).filter((g) => g.source === opts.source)) {
        if (!wanted.has(`${g.permission}|${g.scopeType}|${g.scopeId}`)) {
          inst.revokeGrant(g.id, opts.actorId);
          event("authz.grant_revoked", `${g.permission} at ${g.scopeType}:${g.scopeId} revoked by ${opts.source}`, account.id);
          changed = true;
        }
      }
      for (const p of r.permissions ?? []) {
        const before = inst.grants(account.id).length;
        inst.grant({ accountId: account.id, permission: p.permission, scopeType: p.scopeType, scopeId: p.scopeId, grantedBy: opts.actorId, source: opts.source });
        if (inst.grants(account.id).length > before) {
          event("authz.grant_added", `${p.permission} at ${p.scopeType}:${p.scopeId} from ${opts.source}`, account.id);
          changed = true;
        }
      }
      if (changed && !report.created.includes(account.id)) report.updated.push(account.id);
    });

    // Full sync: accounts linked through this source's issuers but absent from the feed are deprovisioned.
    if (opts.mode === "full") {
      for (const a of store.accounts()) {
        const links = inst.linksForAccount(a.id).filter((l) => l.source === opts.source && issuers.has(l.issuer));
        if (!links.length || links.some((l) => seen.has(`${l.issuer}\u0000${l.subject}`))) continue;
        if (a.disabled && !inst.memberships(a.id).length) continue;
        store.deactivateAccount(a.id, opts.actorId);
        report.deprovisioned.push(a.id);
        event("identity.deprovisioned", `Deprovisioned by ${opts.source} (absent from full sync)`, a.id);
      }
    }
    store.writeData(data);
  });
  inst.recordEvent({ action: "identity.sync_completed", actorId: opts.actorId, detail: `${opts.source} ${opts.mode}: ${report.created.length} created, ${report.updated.length} updated, ${report.deprovisioned.length} deprovisioned, ${report.conflicts.length} conflicts, ${report.rejected.length} rejected`, requestId: opts.requestId });
  return report;
}
