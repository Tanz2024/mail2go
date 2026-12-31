import { terms, tt } from "../../frontend/src/lib/organization";
import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Put, Query, Res } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { operationalReport, operationsTable, type Granularity } from "../../frontend/src/lib/domain/analytics";
import { auditExportCsv, buildAuditExport, pageAudit, toCsv, unifyAudit } from "../../frontend/src/lib/domain/audit-export";
import { centresFor, PERMISSIONS, type Permission } from "../../frontend/src/lib/domain/permissions";
import { buildPolicyVersion, effectivePolicyVersion, DEFAULT_POLICY } from "../../frontend/src/lib/domain/policy";
import { previewRetention, PURGE_DISABLED_REASON, PURGE_ENABLED, retentionItems, validateRetentionInput, type RetentionCategory } from "../../frontend/src/lib/domain/retention";
import { addReturnNote, authorizeReturn, cancelReturn, completeReturn, requestReturnReview, unclaimedQueue } from "../../frontend/src/lib/domain/unclaimed";
import { PARCEL_STATUSES, type DemoData, type Result } from "../../frontend/src/lib/types";
import { config } from "./config";
import { syncDirectory } from "./directory";
import { createStorageLocation, pageStorageInventory, updateStorageLocation } from "../../frontend/src/lib/domain/storage-admin";
import { Access, fail, parse } from "./http";
import { assessHealth, type AlertEngine } from "./monitoring";
import type { Session, Store } from "./store";
import { sweepUnclaimed } from "./worker";

/**
 * Authorised administration. Every route needs a staff session AND an explicit
 * permission grant covering the requested scope; a staff role alone is never
 * enough. All writes are audited as security events.
 */

type CsvRes = { setHeader(k: string, v: string): void };

const rangeSchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  centreId: z.string().max(80).optional(),
  campusId: z.string().max(80).optional(),
  status: z.enum(PARCEL_STATUSES).optional(),
  granularity: z.enum(["day", "week", "month"]).optional(),
  search: z.string().max(60).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

const MAX_RANGE_DAYS = 400;

function range(q: z.infer<typeof rangeSchema>, now = new Date()) {
  const to = q.to ? new Date(q.to) : now;
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 864e5);
  if (from > to) fail({ code: "VALIDATION", message: "The start date must be before the end date." });
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 864e5) fail({ code: "VALIDATION", message: `Choose a range of at most ${MAX_RANGE_DAYS} days.` });
  return { from, to };
}

const auditQuerySchema = rangeSchema.extend({ actions: z.string().max(400).optional(), source: z.enum(["operations", "security"]).optional(), format: z.enum(["csv", "json"]).optional() });

@Controller("api/admin")
export class AdminController {
  constructor(@Inject(Symbol.for("unimail.access")) private readonly access: Access, @Inject(Symbol.for("unimail.alerts")) private readonly alerts: AlertEngine) {}

  private get store(): Store {
    return this.access.store;
  }

  private staff(auth: string | undefined, requestId?: string): Session {
    return this.access.session(auth, "staff", requestId);
  }

  private audit(session: Session, action: string, detail: string, centreId: string | null = null, requestId?: string) {
    this.access.event({ action, actorId: session.id, accountId: session.id, centreId, detail, requestId });
  }

  /** One event per centre in scope, so every centre's auditors can see who exported its data. */
  private auditCentres(session: Session, action: string, detail: string, centres: string[]) {
    for (const c of centres.slice(0, 50)) this.audit(session, action, detail, c);
  }

  private universityScoped(session: Session, permission: Permission) {
    const uni = this.store.read().university.id;
    return this.store.institution.grants(session.id).some((g) => g.permission === permission && g.scopeType === "university" && g.scopeId === uni);
  }

  private write(session: Session) {
    this.access.limit("admin.write", [session.id], { accountId: session.id });
  }

  private respond<T>(res: Result<T>): { ok: true; value: T } {
    if (!res.ok) fail(res.error);
    return { ok: true, value: (res as { ok: true; value: T }).value };
  }

  // ------------------------------------------------------------- who am I (drives the admin navigation)

  @Get("me") me(@Headers("authorization") auth?: string) {
    const session = this.staff(auth);
    const data = this.store.read();
    const grants = this.store.institution.grants(session.id);
    const permissions = Object.fromEntries(PERMISSIONS.map((p) => [p, centresFor(grants, p, data)]).filter(([, c]) => (c as string[]).length)) as Partial<Record<Permission, string[]>>;
    return { accountId: session.id, permissions, grants: grants.map(({ permission, scopeType, scopeId }) => ({ permission, scopeType, scopeId })), dataClassification: config.dataClassification, centres: data.centres.map((c) => ({ id: c.id, name: c.shortName, campusId: c.campusId })), campuses: data.campuses };
  }

  // ------------------------------------------------------------- analytics

  @Get("analytics") analytics(@Headers("authorization") auth: string | undefined, @Query() query: unknown) {
    const session = this.staff(auth);
    const q = parse(rangeSchema, query);
    const data = this.store.read();
    const centres = this.access.scope(session, "analytics.view", data, q);
    const { from, to } = range(q);
    const failedQr = this.store.institution.events({ since: from.toISOString() }).filter((e) => e.action === "pickup.verify_failed" && e.at <= to.toISOString() && e.centreId && centres.includes(e.centreId)).length;
    const outbox = this.outboxStats(data, centres);
    return { ok: true, value: operationalReport(data, { centres, from, to, status: q.status, granularity: (q.granularity ?? "day") as Granularity }, new Date(), { failedQrVerifications: failedQr, notifications: outbox }, config.dataClassification) };
  }

  private outboxStats(data: DemoData, centres: string[]) {
    const parcels = new Set(data.parcels.filter((p) => centres.includes(p.collectionCentreId)).map((p) => p.id));
    const ids = new Set(data.notifications.filter((n) => parcels.has(n.parcelId)).map((n) => n.id));
    const rows = this.store.outbox(10_000).filter((r) => ids.has(r.notificationId));
    return { sent: rows.filter((r) => r.status === "sent").length, failed: rows.filter((r) => r.status === "failed").length, pending: rows.filter((r) => r.status === "pending").length };
  }

  @Get("analytics/parcels") analyticsParcels(@Headers("authorization") auth: string | undefined, @Query() query: unknown) {
    const session = this.staff(auth);
    const q = parse(rangeSchema, query);
    const data = this.store.read();
    const centres = this.access.scope(session, "analytics.view", data, q);
    if (q.search) this.access.limit("search.account", [session.id], { accountId: session.id });
    return { ok: true, value: operationsTable(data, { centres, ...range(q), status: q.status, search: q.search, page: q.page, pageSize: q.pageSize }, new Date()) };
  }

  @Get("analytics/export") analyticsExport(@Headers("authorization") auth: string | undefined, @Query() query: unknown, @Res({ passthrough: true }) res: CsvRes) {
    const session = this.staff(auth);
    const q = parse(rangeSchema, query);
    const data = this.store.read();
    const centres = this.access.scope(session, "analytics.export", data, q);
    this.access.limit("admin.export", [session.id], { accountId: session.id });
    const table = operationsTable(data, { centres, ...range(q), status: q.status, page: 1, pageSize: 100 }, new Date());
    const all = Array.from({ length: Math.min(table.pageCount, 50) }, (_, i) => operationsTable(data, { centres, ...range(q), status: q.status, page: i + 1, pageSize: 100 }, new Date()).items).flat();
    this.auditCentres(session, "analytics.exported", `Exported ${all.length} de-identified parcel rows (${centres.length} centres, ${config.dataClassification} data)`, centres);
    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="unimail-operations-${new Date().toISOString().slice(0, 10)}.csv"`);
    return `# data classification: ${config.dataClassification}\r\n` + toCsv(["tracking", "centre", "status", "received_at", "ready_at", "closed_at", "dwell_minutes", "matched"], all.map((r) => [r.trackingNumber, r.centreId, r.status, r.receivedAt, r.readyAt, r.closedAt, r.dwellMinutes, r.matched]));
  }

  // ------------------------------------------------------------- unclaimed & returns

  @Get("unclaimed") unclaimed(@Headers("authorization") auth: string | undefined, @Query("centreId") centreId?: string) {
    const session = this.staff(auth);
    const data = this.store.read();
    const centres = this.access.scope(session, "unclaimed.manage", data, { centreId });
    const items = unclaimedQueue(data, centres);
    const returns = (data.returns ?? []).filter((r) => centres.includes(r.centreId)).slice(0, 200);
    return { ok: true, value: { items, returns, summary: { waiting: items.length, overdue: items.filter((i) => i.overdue).length, escalated: items.filter((i) => i.escalated).length, openReturns: returns.filter((r) => r.status === "review" || r.status === "authorized").length } } };
  }

  @Post("unclaimed/sweep") @HttpCode(200) sweep(@Headers("authorization") auth: string | undefined) {
    const session = this.staff(auth);
    const data = this.store.read();
    this.access.scope(session, "unclaimed.manage", data);
    this.write(session);
    const res = sweepUnclaimed(this.store);
    this.audit(session, "unclaimed.sweep_run", "Manual reminder/escalation sweep");
    return this.respond(res.ok ? { ok: true, value: { reminders: res.value.reminders, escalations: res.value.escalations } } : res);
  }

  private returnCentre(data: DemoData, caseId: string) {
    const c = (data.returns ?? []).find((r) => r.id === caseId);
    if (!c) fail({ code: "NOT_FOUND", message: "Return case not found." });
    return c!.centreId;
  }

  @Post("returns") @HttpCode(201) openReturn(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.staff(auth);
    const { parcelId, reason } = parse(z.object({ parcelId: z.string().min(1).max(80), reason: z.string().min(5).max(280) }), body);
    const data = this.store.read();
    const parcel = data.parcels.find((p) => p.id === parcelId);
    if (!parcel) fail({ code: "NOT_FOUND", message: "Parcel not found." });
    this.access.scope(session, "unclaimed.manage", data, { centreId: parcel!.collectionCentreId });
    this.write(session);
    return this.respond(this.store.mutate(session.subjectId, (d, ctx) => requestReturnReview(d, parcelId, reason, ctx)));
  }

  @Post("returns/:id/authorize") @HttpCode(200) authorize(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const session = this.staff(auth);
    const { note } = parse(z.object({ note: z.string().max(280).optional() }), body);
    this.access.scope(session, "return.authorize", this.store.read(), { centreId: this.returnCentre(this.store.read(), id) });
    this.write(session);
    return this.respond(this.store.mutate(session.subjectId, (d, ctx) => authorizeReturn(d, id, note ?? "", ctx)));
  }

  @Post("returns/:id/complete") @HttpCode(200) complete(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const session = this.staff(auth);
    const { carrierReference } = parse(z.object({ carrierReference: z.string().min(3).max(120) }), body);
    this.access.scope(session, "unclaimed.manage", this.store.read(), { centreId: this.returnCentre(this.store.read(), id) });
    this.write(session);
    return this.respond(this.store.mutate(session.subjectId, (d, ctx) => completeReturn(d, id, carrierReference, ctx)));
  }

  @Post("returns/:id/cancel") @HttpCode(200) cancel(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const session = this.staff(auth);
    const { reason } = parse(z.object({ reason: z.string().min(3).max(280) }), body);
    this.access.scope(session, "unclaimed.manage", this.store.read(), { centreId: this.returnCentre(this.store.read(), id) });
    this.write(session);
    return this.respond(this.store.mutate(session.subjectId, (d, ctx) => cancelReturn(d, id, reason, ctx)));
  }

  @Post("returns/:id/notes") @HttpCode(200) note(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const session = this.staff(auth);
    const { text } = parse(z.object({ text: z.string().min(2).max(280) }), body);
    this.access.scope(session, "unclaimed.manage", this.store.read(), { centreId: this.returnCentre(this.store.read(), id) });
    this.write(session);
    return this.respond(this.store.mutate(session.subjectId, (d, ctx) => addReturnNote(d, id, text, ctx)));
  }

  // ------------------------------------------------------------- storage locations (individual slots & shared shelves)

  /** Bounded, centre-scoped storage list with search, filters and per-rack summaries. */
  @Get("storage") storage(@Headers("authorization") auth: string | undefined, @Query() query: unknown) {
    const session = this.staff(auth);
    const q = parse(
      z.object({
        centreId: z.string().max(80).optional(),
        rack: z.string().max(8).optional(),
        kind: z.enum(["individual_slot", "shared_shelf"]).optional(),
        status: z.enum(["available", "full", "disabled"]).optional(),
        search: z.string().max(60).optional(),
        page: z.coerce.number().int().min(1).max(10_000).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      query,
    );
    const data = this.store.read();
    const centres = this.access.scope(session, "admin.storage.manage", data, { centreId: q.centreId });
    if (q.search) this.access.limit("search.account", [session.id], { accountId: session.id });
    return { ok: true, value: pageStorageInventory(data, centres, q) };
  }

  @Post("storage") @HttpCode(201) createStorage(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.staff(auth);
    const centreId = typeof (body as { centreId?: unknown })?.centreId === "string" ? (body as { centreId: string }).centreId : "";
    this.access.scope(session, "admin.storage.manage", this.store.read(), { centreId });
    this.write(session);
    const res = this.store.mutate(session.subjectId, (d, ctx) => createStorageLocation(d, body, ctx));
    if (res.ok) this.audit(session, "storage.created", `Storage ${res.value.location.id} created`, centreId);
    return this.respond(res);
  }

  @Post("storage/:id") @HttpCode(200) updateStorage(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const session = this.staff(auth);
    const data = this.store.read();
    const loc = data.locations.find((l) => l.id === id);
    if (!loc) fail({ code: "NOT_FOUND", message: "Storage location not found." });
    this.access.scope(session, "admin.storage.manage", data, { centreId: loc!.collectionCentreId });
    this.write(session);
    // Capacity/occupancy is re-checked inside the same transaction as the write.
    const res = this.store.mutate(session.subjectId, (d, ctx) => updateStorageLocation(d, id, body, ctx));
    if (res.ok) this.audit(session, "storage.updated", `Storage ${id} updated`, loc!.collectionCentreId);
    return this.respond(res);
  }

  // ------------------------------------------------------------- centre policies

  @Get("policies") policies(@Headers("authorization") auth: string | undefined, @Query("centreId") centreId?: string) {
    const session = this.staff(auth);
    const data = this.store.read();
    const centres = this.access.scope(session, "admin.policy.edit", data, { centreId });
    return {
      ok: true,
      value: centres.map((id) => ({
        centreId: id,
        centreName: data.centres.find((c) => c.id === id)?.shortName ?? id,
        effective: effectivePolicyVersion(data, id) ?? { version: 0, policy: DEFAULT_POLICY, effectiveFrom: null, changeNote: "Safe defaults (no version saved)" },
        history: (data.policies ?? []).filter((v) => v.centreId === id).sort((a, b) => b.version - a.version),
      })),
    };
  }

  @Post("policies") @HttpCode(201) savePolicy(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.staff(auth);
    const input = parse(z.object({ centreId: z.string().min(1).max(80), effectiveFrom: z.string().datetime().optional(), changeNote: z.string().max(500), policy: z.unknown() }), body);
    this.access.scope(session, "admin.policy.edit", this.store.read(), { centreId: input.centreId });
    this.write(session);
    const res = this.store.mutate(session.subjectId, (d, ctx) => {
      const built = buildPolicyVersion(d, input, session.subjectId, ctx.now(), ctx.id("pol"));
      if (!built.ok) return { ok: false, error: { code: "VALIDATION", message: built.message } };
      const data = structuredClone(d);
      data.policies = [...(data.policies ?? []), built.version];
      data.audit.unshift({ id: ctx.id("a"), at: ctx.now().toISOString(), actorId: session.subjectId, action: "policy.changed", detail: `Policy v${built.version.version} for ${input.centreId} effective ${built.version.effectiveFrom}: ${built.version.changeNote}` });
      return { ok: true, value: { data, version: built.version } };
    });
    if (res.ok) this.audit(session, "policy.changed", `Centre policy v${res.value.version.version} saved`, input.centreId);
    return this.respond(res);
  }

  // ------------------------------------------------------------- audit search & export

  private auditRecords(session: Session, permission: "audit.view" | "audit.export", q: z.infer<typeof auditQuerySchema>) {
    const data = this.store.read();
    const centres = this.access.scope(session, permission, data, q);
    const { from, to } = range(q);
    const records = unifyAudit(data, this.store.institution.events({ since: from.toISOString() }));
    const actions = q.actions ? q.actions.split(",").map((a) => a.trim()).filter(Boolean).slice(0, 20) : undefined;
    return { records, query: { centres, from, to, actions, source: q.source, page: q.page, pageSize: q.pageSize, includeUnscoped: this.universityScoped(session, permission) } };
  }

  @Get("audit") auditSearch(@Headers("authorization") auth: string | undefined, @Query() query: unknown) {
    const session = this.staff(auth);
    const q = parse(auditQuerySchema, query);
    const { records, query: aq } = this.auditRecords(session, "audit.view", q);
    return { ok: true, value: pageAudit(records, aq) };
  }

  @Get("audit/export") auditExport(@Headers("authorization") auth: string | undefined, @Query() query: unknown, @Res({ passthrough: true }) res: CsvRes) {
    const session = this.staff(auth);
    const q = parse(auditQuerySchema, query);
    const { records, query: aq } = this.auditRecords(session, "audit.export", q);
    this.access.limit("admin.export", [session.id], { accountId: session.id });
    const exp = buildAuditExport(records, aq, { exportId: `exp-${randomUUID()}`, generatedAt: new Date().toISOString(), generatedBy: session.id });
    // The export itself is audited (who, what scope, how many rows) before data leaves.
    this.auditCentres(session, "audit.exported", `Audit export ${exp.metadata.exportId}: ${exp.metadata.rowCount} rows${exp.metadata.truncated ? " (truncated)" : ""}, ${aq.centres.length} centres, format ${q.format ?? "csv"}`, aq.centres);
    if (q.format === "json") return exp;
    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="unimail-audit-${exp.metadata.exportId}.csv"`);
    return auditExportCsv(exp);
  }

  // ------------------------------------------------------------- retention & legal holds

  @Get("retention") retention(@Headers("authorization") auth: string | undefined) {
    const session = this.staff(auth);
    const data = this.store.read();
    const centres = this.access.scope(session, "retention.view", data);
    const inst = this.store.institution;
    const security = inst.events().filter((e) => e.centreId && centres.includes(e.centreId)).map((e) => ({ id: e.id, at: e.at, centreId: e.centreId }));
    const outbox = this.store.outbox(10_000).map((r) => ({ id: r.id, at: r.createdAt }));
    const items = retentionItems(data, centres, { security_audit: security, email_outbox: outbox });
    const holds = inst.legalHolds();
    return { ok: true, value: { purgeEnabled: PURGE_ENABLED, purgeDisabledReason: PURGE_DISABLED_REASON, preview: previewRetention(items, inst.retentionPolicies(), holds, new Date()), policies: inst.retentionPolicies(), holds } };
  }

  /** Retention periods are university-wide decisions: university-scoped grant required. */
  @Put("retention/:category") updateRetention(@Headers("authorization") auth: string | undefined, @Param("category") category: string, @Body() body: unknown) {
    const session = this.staff(auth);
    const input = parse(z.object({ retentionDays: z.number().int().nullable(), approvalReference: z.string().max(200).nullable().optional() }), body);
    const data = this.store.read();
    const grants = this.store.institution.grants(session.id).filter((g) => g.permission === "retention.manage" && g.scopeType === "university" && g.scopeId === data.university.id);
    if (!grants.length) {
      this.audit(session, "security.denied", terms("Retention change refused (needs university-wide retention.manage)"));
      fail({ code: "FORBIDDEN", message: terms("Changing retention needs a university-wide retention permission.") });
    }
    const problem = validateRetentionInput({ category, retentionDays: input.retentionDays, approvalReference: input.approvalReference ?? null });
    if (problem) fail({ code: "VALIDATION", message: problem });
    this.write(session);
    const before = this.store.institution.retentionPolicies().find((p) => p.category === category);
    this.store.institution.setRetentionPolicy({ category: category as RetentionCategory, retentionDays: input.retentionDays, approvalReference: input.approvalReference?.trim() || null, updatedBy: session.id });
    this.audit(session, "retention.policy_changed", `${category}: ${before?.retentionDays ?? "not configured"} → ${input.retentionDays ?? "not configured"} days (approval ref ${input.approvalReference ? "recorded" : "none"})`);
    return { ok: true, value: this.store.institution.retentionPolicies() };
  }

  @Post("legal-holds") @HttpCode(201) addHold(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.staff(auth);
    const input = parse(z.object({ scopeType: z.enum(["parcel", "student", "centre"]), scopeId: z.string().min(1).max(80), reason: z.string().min(5).max(280) }), body);
    const data = this.store.read();
    const centre = input.scopeType === "centre" ? input.scopeId : input.scopeType === "parcel" ? data.parcels.find((p) => p.id === input.scopeId)?.collectionCentreId : data.parcels.find((p) => p.studentId === input.scopeId)?.collectionCentreId;
    if (!centre) fail({ code: "NOT_FOUND", message: "Nothing in your scope matches that hold." });
    this.access.scope(session, "legal_hold.manage", data, { centreId: centre });
    this.write(session);
    const hold = this.store.institution.addLegalHold({ ...input, createdBy: session.id });
    this.audit(session, "retention.legal_hold_added", `Legal hold ${hold.id} on ${input.scopeType}`, centre);
    return { ok: true, value: hold };
  }

  @Post("legal-holds/:id/release") @HttpCode(200) releaseHold(@Headers("authorization") auth: string | undefined, @Param("id") id: string) {
    const session = this.staff(auth);
    const hold = this.store.institution.legalHolds().find((h) => h.id === id);
    if (!hold) fail({ code: "NOT_FOUND", message: "Legal hold not found." });
    const data = this.store.read();
    const centre = hold!.scopeType === "centre" ? hold!.scopeId : hold!.scopeType === "parcel" ? data.parcels.find((p) => p.id === hold!.scopeId)?.collectionCentreId : data.parcels.find((p) => p.studentId === hold!.scopeId)?.collectionCentreId;
    this.access.scope(session, "legal_hold.manage", data, { centreId: centre });
    this.write(session);
    if (!this.store.institution.releaseLegalHold(id, session.id)) fail({ code: "INVALID_TRANSITION", message: "This hold was already released." });
    this.audit(session, "retention.legal_hold_released", `Legal hold ${id} released`, centre ?? null);
    return { ok: true };
  }

  /** Irreversible deletion is deliberately unavailable in this release. The attempt is audited. */
  @Post("retention/purge") @HttpCode(403) purge(@Headers("authorization") auth: string | undefined) {
    const session = this.staff(auth);
    this.audit(session, "retention.purge_refused", "Purge requested and refused (disabled)");
    return { ok: false, error: { code: "FORBIDDEN", message: PURGE_DISABLED_REASON } };
  }

  // ------------------------------------------------------------- monitoring & alerts

  @Get("monitoring") monitoring(@Headers("authorization") auth: string | undefined) {
    const session = this.staff(auth);
    this.access.scope(session, "monitoring.view", this.store.read());
    const since = new Date(Date.now() - 60 * 60_000).toISOString();
    const inst = this.store.institution;
    return {
      ok: true,
      value: {
        health: assessHealth(this.store),
        outbox: this.store.outboxStats(),
        lastHour: {
          failedLogins: inst.countEvents("auth.login_failed", since),
          failedQr: inst.countEvents("pickup.verify_failed", since),
          refusedHandovers: inst.countEvents("pickup.handover_refused", since),
          rateLimited: inst.countEvents("security.rate_limited", since),
          denied: inst.countEvents("security.denied", since),
          workflowErrors: inst.countEvents("workflow.error", since),
        },
        workers: inst.heartbeats(),
        rateLimiter: { kind: this.store.limiter.kind, sharedAcrossInstances: this.store.limiter.sharedAcrossInstances },
        connectionPool: { provider: "sqlite", note: "Single embedded connection per process; no pool." },
        backup: { lastSuccess: this.store.meta("backup.last_success"), lastFailure: this.store.meta("backup.last_failure") },
        metrics: this.access.metrics.snapshot(),
        alerts: this.alertView(),
      },
    };
  }

  private alertView() {
    const states = new Map(this.store.institution.alertStates().map((s) => [s.ruleId, s]));
    return {
      transport: this.alerts.transport.name,
      rules: this.alerts.effectiveRules().map((r) => ({ id: r.id, description: r.description, threshold: r.threshold, enabled: r.enabled, state: states.get(r.id)?.state ?? "ok", since: states.get(r.id)?.since ?? null, value: states.get(r.id)?.value ?? null, lastNotifiedAt: states.get(r.id)?.lastNotifiedAt ?? null })),
      recent: "sent" in this.alerts.transport ? (this.alerts.transport as unknown as { sent: unknown[] }).sent.slice(-20) : [],
    };
  }

  @Post("alerts/evaluate") @HttpCode(200) async evaluate(@Headers("authorization") auth: string | undefined) {
    const session = this.staff(auth);
    this.access.scope(session, "monitoring.view", this.store.read());
    this.write(session);
    return { ok: true, value: { notifications: await this.alerts.evaluate(), alerts: this.alertView() } };
  }

  @Put("alerts/rules/:id") updateAlertRule(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const session = this.staff(auth);
    this.access.scope(session, "alerts.manage", this.store.read());
    const input = parse(z.object({ enabled: z.boolean(), threshold: z.number().min(0).max(1_000_000) }), body);
    if (!this.alerts.rules.some((r) => r.id === id)) fail({ code: "NOT_FOUND", message: "Unknown alert rule." });
    this.write(session);
    this.store.institution.setAlertRule(id, input.enabled, input.threshold, session.id);
    this.audit(session, "alerts.rule_changed", `Alert ${id}: enabled=${input.enabled}, threshold=${input.threshold}`);
    return { ok: true, value: this.alertView() };
  }

  // ------------------------------------------------------------- identity & permissions (university scope)

  private requireUniversity(session: Session, permission: Permission) {
    const data = this.store.read();
    const ok = this.store.institution.grants(session.id).some((g) => g.permission === permission && g.scopeType === "university" && g.scopeId === data.university.id);
    if (!ok) {
      this.audit(session, "security.denied", tt`Refused ${permission} (university scope required)`);
      fail({ code: "FORBIDDEN", message: terms("This needs a university-wide administrator permission.") });
    }
  }

  @Get("identity/accounts") accounts(@Headers("authorization") auth: string | undefined) {
    const session = this.staff(auth);
    this.requireUniversity(session, "admin.identity.manage");
    const inst = this.store.institution;
    return {
      ok: true,
      value: this.store.accounts().map((a) => ({
        id: a.id,
        role: a.role,
        subjectId: a.subjectId,
        email: a.email,
        disabled: a.disabled,
        links: inst.linksForAccount(a.id).map((l) => ({ issuer: l.issuer, subject: l.subject, source: l.source, linkedAt: l.linkedAt })),
        memberships: inst.memberships(a.id),
        grants: inst.grants(a.id).map(({ id, permission, scopeType, scopeId, source }) => ({ id, permission, scopeType, scopeId, source })),
      })),
    };
  }

  @Post("identity/sync") @HttpCode(200) sync(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.staff(auth);
    this.requireUniversity(session, "admin.identity.manage");
    const input = parse(z.object({ source: z.string().regex(/^[a-z0-9][a-z0-9._-]{2,40}$/, "Use a short source name."), mode: z.enum(["incremental", "full"]), records: z.array(z.unknown()).max(5000) }), body);
    this.write(session);
    return { ok: true, value: syncDirectory(this.store, input.records, { source: input.source, mode: input.mode, actorId: session.id }) };
  }

  /** Explicit, audited link of an existing account to an institutional identity (never automatic). */
  @Post("identity/links") @HttpCode(201) link(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.staff(auth);
    this.requireUniversity(session, "admin.identity.manage");
    const input = parse(z.object({ accountId: z.string().min(1), issuer: z.string().url(), subject: z.string().min(1).max(255), verification: z.string().min(10).max(280) }), body);
    if (input.accountId === session.id) fail({ code: "FORBIDDEN", message: "You can't link an identity to your own account." });
    if (!this.store.account(input.accountId)) fail({ code: "NOT_FOUND", message: "Account not found." });
    this.write(session);
    const r = this.store.institution.createLink({ issuer: input.issuer, subject: input.subject, accountId: input.accountId, linkedBy: session.id, source: "manual-admin" });
    if (!r.ok) {
      this.audit(session, "identity.link_refused", r.reason);
      fail({ code: "VALIDATION", message: r.reason });
    }
    this.audit(session, "identity.linked", `Linked account ${input.accountId} to an institutional identity (manual; verification recorded)`);
    return { ok: true };
  }

  @Post("identity/accounts/:id/deactivate") @HttpCode(200) deactivate(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const session = this.staff(auth);
    this.requireUniversity(session, "admin.identity.manage");
    const { reason } = parse(z.object({ reason: z.string().min(5).max(280) }), body);
    if (id === session.id) fail({ code: "FORBIDDEN", message: "You can't deactivate your own account." });
    if (!this.store.account(id)) fail({ code: "NOT_FOUND", message: "Account not found." });
    this.write(session);
    this.store.deactivateAccount(id, session.id);
    this.audit(session, "identity.deactivated", `Account ${id} deactivated: ${reason}`);
    return { ok: true };
  }

  @Post("identity/accounts/:id/activate") @HttpCode(200) activate(@Headers("authorization") auth: string | undefined, @Param("id") id: string) {
    const session = this.staff(auth);
    this.requireUniversity(session, "admin.identity.manage");
    if (!this.store.account(id)) fail({ code: "NOT_FOUND", message: "Account not found." });
    this.write(session);
    this.store.activateAccount(id);
    // Memberships are not restored: they must come back from the authoritative source.
    this.audit(session, "identity.activated", `Account ${id} reactivated (memberships must be re-provisioned)`);
    return { ok: true };
  }

  @Post("permissions") @HttpCode(201) grant(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.staff(auth);
    this.requireUniversity(session, "admin.staff.manage");
    const input = parse(z.object({ accountId: z.string().min(1), permission: z.enum(PERMISSIONS), scopeType: z.enum(["university", "campus", "centre"]), scopeId: z.string().min(1) }), body);
    if (input.accountId === session.id) fail({ code: "FORBIDDEN", message: "You can't change your own permissions." });
    const target = this.store.account(input.accountId);
    if (!target || target.role !== "staff" || target.disabled) fail({ code: "VALIDATION", message: "Permissions can only be granted to active staff accounts." });
    const data = this.store.read();
    const exists = input.scopeType === "university" ? input.scopeId === data.university.id : input.scopeType === "campus" ? data.campuses.some((c) => c.id === input.scopeId) : data.centres.some((c) => c.id === input.scopeId);
    if (!exists) fail({ code: "VALIDATION", message: "That scope doesn't exist." });
    this.write(session);
    const g = this.store.institution.grant({ ...input, grantedBy: session.id, source: "manual-admin" });
    this.audit(session, "authz.grant_added", `${input.permission} at ${input.scopeType}:${input.scopeId} granted to ${input.accountId}`);
    return { ok: true, value: g };
  }

  @Post("permissions/:id/revoke") @HttpCode(200) revoke(@Headers("authorization") auth: string | undefined, @Param("id") id: string) {
    const session = this.staff(auth);
    this.requireUniversity(session, "admin.staff.manage");
    this.write(session);
    const g = this.store.institution.revokeGrant(id, session.id);
    if (!g) fail({ code: "NOT_FOUND", message: "Active grant not found." });
    this.audit(session, "authz.grant_revoked", `${g!.permission} at ${g!.scopeType}:${g!.scopeId} revoked from ${g!.accountId}`);
    return { ok: true };
  }
}
