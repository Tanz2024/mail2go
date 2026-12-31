import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { config } from "../config";
import { createPostgresConnection, verifyPostgresSchema, type PostgresConnection } from "./connection";
import { normalizeIdentityNumber } from "./otp";

/**
 * Authoritative eligibility registry import / sync (migration 0012). Run on the server by an approved
 * operator, from a roster the university provided or a verified directory export — never typed by hand:
 *
 *   POSTGRES_RUNTIME_URL=… node backend/dist/backend/src/postgres/eligibility-import.js \
 *     --file roster.csv --university <university_id> --source "<roster name / reference>" --operator "<your name>" \
 *     [--apply] [--deactivate-missing] [--skip-invalid]
 *
 * CSV header (any order): identity_type,identity_number,email,status[,campus_code][,source_reference]
 *   identity_type: student | staff     status: active | inactive | revoked
 *
 * - Dry run by default: nothing changes until --apply. Every run (dry or not) is recorded and audited.
 * - Idempotent: re-importing the same file changes nothing. Keyed by (university, type, id number).
 * - An id that changes its address, or an address claimed by two ids, is refused (no identity collisions).
 * - --apply refuses the whole file if any row is invalid, unless --skip-invalid is given.
 * - --deactivate-missing marks ACTIVE records from the same --source that are not in the file inactive.
 * - Withdrawing a record (inactive/revoked) ends that person's sessions at once.
 */

const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const STATUSES = new Set(["active", "inactive", "revoked"]);

export interface ImportOptions { csv: string; universityId: string; source: string; operator: string; apply: boolean; deactivateMissing?: boolean; skipInvalid?: boolean }
export interface ImportReport { importId: string; applied: boolean; inserted: number; updated: number; unchanged: number; deactivated: number; rejected: { line: number; reason: string }[] }

/** Minimal RFC 4180 parser (quoted fields, doubled quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false; else field += ch; continue; }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
    else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

export async function importEligibility(db: PostgresConnection, o: ImportOptions): Promise<ImportReport> {
  if (o.source.trim().length < 2 || o.operator.trim().length < 2) throw new Error("--source and --operator are required.");
  const rows = parseCsv(o.csv.replace(/^﻿/, ""));
  const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  for (const h of ["identity_type", "identity_number", "email", "status"]) if (!header.includes(h)) throw new Error(`CSV header is missing "${h}".`);
  const col = (r: string[], name: string) => (header.indexOf(name) >= 0 ? (r[header.indexOf(name)] ?? "").trim() : "");
  const report: ImportReport = { importId: id("elimp"), applied: false, inserted: 0, updated: 0, unchanged: 0, deactivated: 0, rejected: [] };

  return db.transaction(async (tx) => {
    if (!(await tx.query(`SELECT 1 FROM universities WHERE id=$1`, [o.universityId])).rows[0]) throw new Error(`No university with id ${o.universityId}.`);
    // One import at a time per university, so two operators can't interleave.
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`eligibility-import:${o.universityId}`]);
    const campuses = new Map((await tx.query<{ id: string; code: string }>(`SELECT id,code FROM campuses WHERE university_id=$1`, [o.universityId])).rows.map((c) => [c.code.toUpperCase(), c.id]));
    const seenKeys = new Set<string>(), seenEmails = new Set<string>(), valid: { line: number; type: string; number: string; email: string; status: string; campusId: string | null; ref: string | null }[] = [];
    rows.forEach((r, i) => {
      const line = i + 2, type = col(r, "identity_type").toLowerCase(), number = normalizeIdentityNumber(col(r, "identity_number")), email = col(r, "email").toLowerCase(), status = col(r, "status").toLowerCase() || "active";
      const campusCode = col(r, "campus_code").toUpperCase(), ref = col(r, "source_reference") || null;
      const reject = (reason: string) => report.rejected.push({ line, reason });
      if (type !== "student" && type !== "staff") return reject("identity_type must be student or staff");
      if (!/^[A-Z0-9-]{3,20}$/.test(number)) return reject("identity_number must be 3–20 letters, digits or dashes");
      if (!STATUSES.has(status)) return reject("status must be active, inactive or revoked");
      if (type === "student") {
        const memberRule = config.otp.studentEmailPattern, m = memberRule?.exec(email);
        if (memberRule && (!m || m[0].length !== email.length || normalizeIdentityNumber(m[1] ?? "") !== number)) return reject("student email must follow the student address rule and carry the same student number");
        if (!memberRule && config.otp.memberDomainPattern && !config.otp.memberDomainPattern.test(email)) return reject("email is not in UNIMAIL_MEMBER_EMAIL_DOMAINS");
      } else if ((config.otp.staffEmailPattern && !config.otp.staffEmailPattern.test(email)) || config.otp.studentEmailPattern?.test(email)) return reject("staff email must follow the staff address rule");
      if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return reject("email is not a valid address");
      if (campusCode && !campuses.has(campusCode)) return reject(`unknown campus_code ${campusCode}`);
      const key = `${type}:${number}`;
      if (seenKeys.has(key)) return reject(`duplicate ${type} id in file`);
      if (seenEmails.has(email)) return reject("duplicate email in file");
      seenKeys.add(key); seenEmails.add(email);
      valid.push({ line, type, number, email, status, campusId: campusCode ? campuses.get(campusCode)! : null, ref });
    });

    const withdrawn: string[] = [];
    for (const v of valid) {
      const existing = (await tx.query<{ id: string; email: string; status: string; campus_id: string | null; source_reference: string | null; user_id: string | null }>(`SELECT id,email::text AS email,status,campus_id,source_reference,user_id FROM eligible_identities WHERE university_id=$1 AND identity_type=$2 AND identity_number=$3 FOR UPDATE`, [o.universityId, v.type, v.number])).rows[0];
      const owner = (await tx.query<{ id: string }>(`SELECT id FROM eligible_identities WHERE university_id=$1 AND email=$2`, [o.universityId, v.email])).rows[0];
      if (owner && owner.id !== existing?.id) { report.rejected.push({ line: v.line, reason: "email already belongs to a different identity" }); continue; }
      // A linked account keeps its address: re-pointing it would hand one person's account to another mailbox.
      if (existing && existing.email !== v.email && existing.user_id) { report.rejected.push({ line: v.line, reason: "identity is linked to an account; an address change needs a manual review" }); continue; }
      if (!existing) {
        report.inserted++;
        if (o.apply) await tx.query(`INSERT INTO eligible_identities (id,university_id,identity_type,identity_number,email,status,campus_id,source,source_reference,verified_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`, [id("elig"), o.universityId, v.type, v.number, v.email, v.status, v.campusId, o.source, v.ref]);
        continue;
      }
      const campusId = v.campusId ?? existing.campus_id;
      if (existing.email === v.email && existing.status === v.status && existing.campus_id === campusId && (v.ref ?? existing.source_reference) === existing.source_reference) { report.unchanged++; if (o.apply) await tx.query(`UPDATE eligible_identities SET verified_at=now(),source=$2 WHERE id=$1`, [existing.id, o.source]); continue; }
      report.updated++;
      if (existing.status === "active" && v.status !== "active" && existing.user_id) withdrawn.push(existing.user_id);
      if (o.apply) await tx.query(`UPDATE eligible_identities SET email=$2,status=$3,campus_id=$4,source=$5,source_reference=COALESCE($6,source_reference),verified_at=now(),updated_at=now() WHERE id=$1`, [existing.id, v.email, v.status, campusId, o.source, v.ref]);
    }
    if (o.deactivateMissing) {
      const keep = valid.map((v) => `${v.type}:${v.number}`);
      const missing = (await tx.query<{ id: string; user_id: string | null }>(`SELECT id,user_id FROM eligible_identities WHERE university_id=$1 AND source=$2 AND status='active' AND NOT ((identity_type || ':' || identity_number) = ANY($3::text[])) FOR UPDATE`, [o.universityId, o.source, keep])).rows;
      report.deactivated = missing.length;
      for (const m of missing) if (m.user_id) withdrawn.push(m.user_id);
      if (o.apply && missing.length) await tx.query(`UPDATE eligible_identities SET status='inactive',updated_at=now() WHERE id=ANY($1::text[])`, [missing.map((m) => m.id)]);
    }
    if (o.apply && report.rejected.length && !o.skipInvalid) throw Object.assign(new Error(`${report.rejected.length} row(s) are invalid; nothing was changed. Fix them or pass --skip-invalid.`), { report });
    if (o.apply && withdrawn.length) {
      await tx.query(`DELETE FROM legacy_auth_sessions s USING legacy_auth_accounts la WHERE la.id=s.account_id AND la.subject_id=ANY($1::text[])`, [withdrawn]);
      await tx.query(`UPDATE centre_memberships SET valid_until=now() WHERE user_id=ANY($1::text[]) AND (valid_until IS NULL OR valid_until>now()) AND user_id IN (SELECT user_id FROM eligible_identities WHERE identity_type='staff' AND user_id=ANY($1::text[]))`, [withdrawn]);
    }
    report.applied = o.apply;
    const fileSha = createHash("sha256").update(o.csv).digest("hex");
    await tx.query(`INSERT INTO eligibility_imports (id,university_id,source,operator,file_sha256,dry_run,inserted,updated,unchanged,deactivated,rejected) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [report.importId, o.universityId, o.source, o.operator, fileSha, !o.apply, report.inserted, report.updated, report.unchanged, report.deactivated, report.rejected.length]);
    await tx.query(`INSERT INTO audit_events (id,actor_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,NULL,$2,'eligibility_import',$3,$4::jsonb,$5)`, [id("audit"), o.apply ? "eligibility.import_applied" : "eligibility.import_dry_run", report.importId, JSON.stringify({ operator: o.operator, source: o.source, fileSha256: fileSha, inserted: report.inserted, updated: report.updated, unchanged: report.unchanged, deactivated: report.deactivated, rejected: report.rejected.length, sessionsEnded: withdrawn.length }), createHash("sha256").update(id("event")).digest("hex")]);
    return report;
  });
}

function arg(name: string) { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; }

async function main() {
  const file = arg("file"), universityId = arg("university")?.trim(), source = arg("source")?.trim(), operator = arg("operator")?.trim() || process.env.SUDO_USER;
  if (!file || !universityId || !source || !operator) throw new Error("Usage: eligibility-import --file <roster.csv> --university <id> --source <roster reference> --operator <name> [--apply] [--deactivate-missing] [--skip-invalid]");
  const db = createPostgresConnection(process.env.POSTGRES_RUNTIME_URL);
  await db.connect();
  try {
    await verifyPostgresSchema(db);
    const report = await importEligibility(db, { csv: readFileSync(file, "utf8"), universityId, source, operator: `operator:${operator}`, apply: process.argv.includes("--apply"), deactivateMissing: process.argv.includes("--deactivate-missing"), skipInvalid: process.argv.includes("--skip-invalid") });
    for (const r of report.rejected) console.log(`  line ${r.line}: ${r.reason}`);
    console.log(`${report.applied ? "Applied" : "Dry run (nothing changed; add --apply)"} — import ${report.importId}: ${report.inserted} new, ${report.updated} updated, ${report.unchanged} unchanged, ${report.deactivated} deactivated, ${report.rejected.length} rejected.`);
  } finally { await db.close(); }
}

if (require.main === module) main().catch((error) => { const report = (error as { report?: ImportReport }).report; for (const r of report?.rejected ?? []) console.error(`  line ${r.line}: ${r.reason}`); console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
