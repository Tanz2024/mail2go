import { tt } from "../organization";
import type { DemoData, ID } from "../types";

/**
 * Audit search and export: one record shape for operational (parcel) events
 * and security events (sign-in, identity, permissions, exports), scoped to
 * centres, bounded, and redacted by default.
 */

export const AUDIT_EXPORT_MAX_ROWS = 5000;
export const AUDIT_PAGE_MAX = 200;

export interface UnifiedAuditRecord {
  id: ID;
  at: string;
  source: "operations" | "security";
  action: string;
  actorId: string;
  centreId: ID | null;
  parcelId: ID | null;
  detail: string;
}

export interface SecurityEventLike {
  id: string;
  at: string;
  action: string;
  actorId: string | null;
  centreId: string | null;
  detail: string;
}

export interface AuditQuery {
  centres: readonly ID[];
  from?: Date;
  to?: Date;
  /** Exact actions or prefixes ending in "." (e.g. "pickup."). */
  actions?: string[];
  source?: "operations" | "security";
  /** University-scoped auditors also see events not tied to a centre (identity, system). */
  includeUnscoped?: boolean;
  page?: number;
  pageSize?: number;
}

const PATTERNS: [RegExp, string][] = [
  [/\bUM-[A-Z0-9]{4}-[A-Z0-9]{4}\b/gi, "[pickup-code]"],
  [/\b[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b/g, "[code]"],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]"],
  [/\b\d{6,}\b/g, "[number]"],
  [/\b[A-Za-z0-9_-]{32,}\b/g, "[token]"],
  [/(token|password|secret|code)=([^\s&]+)/gi, "$1=[redacted]"],
];

/** Names that the engine writes into known audit templates. */
const NAME_TEMPLATES: [RegExp, string][] = [
  [/^(Proxy request for )(.+)$/, "$1[name]"],
  [/^(Collection permission used by )(.+)$/, "$1[name]"],
  [/(to authorised proxy )([^;]+)(;)/, "$1[name]$3"],
  [/^(Proxy permission for )(.+)( cancelled by the student)$/, "$1[name]$3"],
  [/^(Proxy (?:approved|rejected) for )(.+?)( —|$)/, "$1[name]$3"],
];

/** Removes codes, tokens, emails, long numbers and names from free-text audit detail. */
export function redactDetail(detail: string): string {
  let out = detail;
  for (const [re, sub] of NAME_TEMPLATES) out = out.replace(re, sub);
  for (const [re, sub] of PATTERNS) out = out.replace(re, sub);
  return out;
}

export function unifyAudit(data: DemoData, security: readonly SecurityEventLike[]): UnifiedAuditRecord[] {
  const centreOf = new Map(data.parcels.map((p) => [p.id, p.collectionCentreId]));
  const ops: UnifiedAuditRecord[] = data.audit.map((a) => ({ id: a.id, at: a.at, source: "operations", action: a.action, actorId: a.actorId, centreId: a.parcelId ? (centreOf.get(a.parcelId) ?? null) : null, parcelId: a.parcelId ?? null, detail: a.detail }));
  const sec: UnifiedAuditRecord[] = security.map((e) => ({ id: e.id, at: e.at, source: "security", action: e.action, actorId: e.actorId ?? "anonymous", centreId: e.centreId, parcelId: null, detail: e.detail }));
  return ops.concat(sec).sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}

const matchesAction = (action: string, wanted?: string[]) => !wanted?.length || wanted.some((w) => (w.endsWith(".") ? action.startsWith(w) : action === w));

/**
 * Filters to the permitted centres. Records with no centre (e.g. identity or
 * system events) are excluded unless the caller is university-scoped: unscoped
 * data never leaks into a centre- or campus-scoped export.
 */
export function filterAudit(records: readonly UnifiedAuditRecord[], q: AuditQuery): UnifiedAuditRecord[] {
  return records.filter(
    (r) =>
      (r.centreId === null ? !!q.includeUnscoped : q.centres.includes(r.centreId)) &&
      (!q.source || r.source === q.source) &&
      (!q.from || Date.parse(r.at) >= q.from.getTime()) &&
      (!q.to || Date.parse(r.at) <= q.to.getTime()) &&
      matchesAction(r.action, q.actions),
  );
}

export function pageAudit(records: readonly UnifiedAuditRecord[], q: AuditQuery, redact = true) {
  const rows = filterAudit(records, q);
  const pageSize = Math.min(Math.max(1, Math.floor(q.pageSize ?? 50)), AUDIT_PAGE_MAX);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(Math.max(1, Math.floor(q.page ?? 1)), pageCount);
  const items = rows.slice((page - 1) * pageSize, page * pageSize).map((r) => (redact ? { ...r, detail: redactDetail(r.detail) } : r));
  return { items, total: rows.length, page, pageSize, pageCount };
}

/** Neutralises spreadsheet formulas (OWASP CSV injection) and quotes every cell. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r|%]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
}

export function toCsv(header: readonly string[], rows: readonly (readonly unknown[])[]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export interface AuditExport {
  metadata: { exportId: string; generatedAt: string; generatedBy: string; centres: readonly ID[]; from: string | null; to: string | null; actions: string[]; rowCount: number; truncated: boolean; redacted: true; maxRows: number };
  records: UnifiedAuditRecord[];
}

/** Bounded, always-redacted export. Truncation is reported, never silent. */
export function buildAuditExport(records: readonly UnifiedAuditRecord[], q: AuditQuery, meta: { exportId: string; generatedAt: string; generatedBy: string }): AuditExport {
  const rows = filterAudit(records, q);
  const truncated = rows.length > AUDIT_EXPORT_MAX_ROWS;
  const kept = rows.slice(0, AUDIT_EXPORT_MAX_ROWS).map((r) => ({ ...r, detail: redactDetail(r.detail) }));
  return {
    metadata: { ...meta, centres: q.centres, from: q.from?.toISOString() ?? null, to: q.to?.toISOString() ?? null, actions: q.actions ?? [], rowCount: kept.length, truncated, redacted: true, maxRows: AUDIT_EXPORT_MAX_ROWS },
    records: kept,
  };
}

export function auditExportCsv(exp: AuditExport): string {
  const m = exp.metadata;
  const preface = tt`# UniMail audit export ${m.exportId}; generated ${m.generatedAt}; rows ${m.rowCount}${m.truncated ? " (TRUNCATED at limit)" : ""}; redacted\r\n`;
  return preface + toCsv(["id", "at", "source", "action", "actor", "centre", "parcel", "detail"], exp.records.map((r) => [r.id, r.at, r.source, r.action, r.actorId, r.centreId, r.parcelId, r.detail]));
}
