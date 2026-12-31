import { terms, tt } from "../organization";
import type { Courier, DemoData, ID, Parcel, ParcelSize, Result, Student } from "../types";
import { COURIERS } from "../types";
import { registerParcel, type EngineContext } from "./engine";
import { normaliseTracking } from "./format";

/**
 * CSV bulk import (pure; runs server-side and in the local demo).
 *
 * Each row is classified before anything is written:
 *   imported  – valid and matched to exactly one student
 *   exception – valid but no confident student match; registered as an
 *               unmatched parcel so it appears under Parcels → Exceptions
 *   duplicate – tracking number already registered, or repeated in the file
 *   invalid   – cannot be registered (missing/invalid fields); skipped
 */

/** Label name stored for batch-scanned parcels: the courier label was not read, so staff match them from Exceptions. */
export const BATCH_LABEL_NAME = "Name not recorded (batch scan)";

export const IMPORT_MAX_ROWS = 500;
export const IMPORT_MAX_BYTES = 512 * 1024;

export type ImportOutcome = "imported" | "exception" | "duplicate" | "invalid";

export interface ImportRow {
  /** 1-based line number in the file (header is line 1). */
  line: number;
  trackingNumber: string;
  courier: Courier;
  size: ParcelSize;
  labelName: string;
  studentNumber: string;
  outcome: ImportOutcome;
  studentId: ID | null;
  studentName?: string;
  /** Why the row is an exception/duplicate/invalid, or a warning on an imported row. */
  reason?: string;
  /** The file's own note for this parcel. */
  notes?: string;
  /** Set once the row has been persisted. */
  parcelId?: ID;
}

export interface ImportSummary {
  total: number;
  imported: number;
  exception: number;
  duplicate: number;
  invalid: number;
}

export interface ImportReport {
  rows: ImportRow[];
  summary: ImportSummary;
}

// ----------------------------------------------------------------- CSV parsing

/** RFC 4180-style parser: quoted fields, escaped quotes, CRLF, BOM; comma or semicolon delimited. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((f) => f.trim())).filter((r) => r.some((f) => f !== ""));
}

const COLUMN_ALIASES: Record<"tracking" | "courier" | "size" | "studentNumber" | "name" | "notes", string[]> = {
  tracking: ["tracking", "trackingnumber", "trackingno", "awb", "consignment"],
  courier: ["courier", "carrier"],
  size: ["size", "parcelsize"],
  studentNumber: ["studentid", "studentnumber", "studentno", "matric", "matricno", "matricnumber"],
  name: ["name", "studentname", "recipient", "recipientname", "labelname"],
  notes: ["notes", "note", "remarks"],
};

const headerKey = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Canonical template offered to staff for download. */
/** CSV for a batch of scanned labels. Every row goes to Exceptions: a batch never assigns a recipient. */
export function batchCsv(codes: string[], courier: Courier, size: ParcelSize): string {
  const cell = (v: string) => (/[",;\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  return ["tracking_number,courier,size,name", ...codes.map((code) => [code, courier, size, BATCH_LABEL_NAME].map(cell).join(","))].join("\n");
}

export const IMPORT_TEMPLATE = "tracking_number,courier,size,student_id,name,notes\nMY123450001,Pos Laju,S,2023456789,Nur Aina Sofea,\nJT7788000002,J&T Express,M,,Daniel Lim Wei Jie,Fragile\n";

// ----------------------------------------------------------------- matching

const normName = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(binti|bin|a\/p|a\/l|bt|bte)\b/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

type Match = { student: Student; warning?: string } | { student: null; reason: string };

export function matchStudent(students: Student[], studentNumber: string, name: string): Match {
  const num = studentNumber.replace(/\s+/g, "");
  if (num) {
    const byId = students.find((s) => s.studentNumber === num);
    if (byId) {
      const tokens = normName(name);
      const known = new Set([...normName(byId.name), ...normName(byId.preferredName)]);
      const differs = tokens.length > 0 && !tokens.some((t) => known.has(t));
      // An ID whose label name contradicts the record could be a typo for someone else's ID: verify by hand.
      if (differs) return { student: null, reason: tt`Student ID ${num} belongs to a different name on file — verify before matching` };
      return { student: byId };
    }
  }
  if (!num && name === BATCH_LABEL_NAME) return { student: null, reason: terms("Batch scan — read the label and match the student") };
  const tokens = normName(name);
  if (!tokens.length) return { student: null, reason: num ? tt`No student with ID ${num}` : terms("No student ID or name") };
  const key = tokens.join(" ");
  const exact = students.filter((s) => normName(s.name).join(" ") === key);
  // A partial name only counts when every word appears in the student's name (≥ 2 words, to avoid "Aina" matching many).
  const candidates = exact.length ? exact : tokens.length >= 2 ? students.filter((s) => tokens.every((t) => normName(s.name).includes(t))) : [];
  const prefix = num ? tt`No student with ID ${num}; ` : "";
  // A name is never proof of ownership — even a unique one (the right student may not be registered yet,
  // or share it with someone who is). Name-only rows go to Exceptions; staff verify and match them there.
  if (candidates.length === 1) return { student: null, reason: tt`${prefix}name only — verify the student's ID before matching` };
  if (candidates.length > 1) return { student: null, reason: tt`${prefix}name only — ${candidates.length} students share this name; verify the student's ID` };
  return { student: null, reason: tt`${prefix}no student named "${name}"` };
}

// ----------------------------------------------------------------- planning

function summarise(rows: ImportRow[]): ImportSummary {
  const s: ImportSummary = { total: rows.length, imported: 0, exception: 0, duplicate: 0, invalid: 0 };
  for (const r of rows) s[r.outcome]++;
  return s;
}

/** Classifies every row without writing anything (used for the preview). */
export function planImport(data: Pick<DemoData, "students"> & { parcels: Pick<Parcel, "trackingNumber">[] }, csv: string): Result<ImportReport> {
  if (new TextEncoder().encode(csv).length > IMPORT_MAX_BYTES) return { ok: false, error: { code: "VALIDATION", message: "That file is too large. Split it into files under 500 KB." } };
  const table = parseCsv(csv);
  if (table.length < 2) return { ok: false, error: { code: "VALIDATION", message: "The file has no parcel rows. Use the template's header row." } };
  if (table.length - 1 > IMPORT_MAX_ROWS) return { ok: false, error: { code: "VALIDATION", message: `Import at most ${IMPORT_MAX_ROWS} parcels at a time.` } };

  const header = table[0].map(headerKey);
  const col = Object.fromEntries(Object.entries(COLUMN_ALIASES).map(([k, aliases]) => [k, header.findIndex((h) => aliases.includes(h))])) as Record<keyof typeof COLUMN_ALIASES, number>;
  if (col.tracking < 0) return { ok: false, error: { code: "VALIDATION", message: "Missing a tracking number column (e.g. \"tracking_number\")." } };
  if (col.studentNumber < 0 && col.name < 0) return { ok: false, error: { code: "VALIDATION", message: "Add a \"student_id\" or \"name\" column so parcels can be matched." } };

  const existing = new Set(data.parcels.map((p) => normaliseTracking(p.trackingNumber)));
  const seen = new Map<string, number>();
  const rows: ImportRow[] = table.slice(1).map((cells, i) => {
    const get = (k: keyof typeof COLUMN_ALIASES) => (col[k] >= 0 ? (cells[col[k]] ?? "").trim() : "");
    const trackingNumber = normaliseTracking(get("tracking"));
    const rawCourier = get("courier");
    const courier = (COURIERS.find((c) => c.toLowerCase() === rawCourier.toLowerCase()) ?? "Other") as Courier;
    const rawSize = get("size").toUpperCase();
    const size = (rawSize || "M") as ParcelSize;
    const labelName = get("name");
    const studentNumber = get("studentNumber");
    const notes = get("notes");
    const base = { line: i + 2, trackingNumber, courier, size, labelName, studentNumber, studentId: null, ...(notes ? { notes } : {}) };

    const invalid = (reason: string): ImportRow => ({ ...base, outcome: "invalid", reason });
    if (!trackingNumber) return invalid("Tracking number is missing");
    if (trackingNumber.length < 6 || trackingNumber.length > 40) return invalid("Tracking number must be 6–40 characters");
    if (!/^[A-Z0-9]+$/.test(trackingNumber)) return invalid("Tracking number may only contain letters and digits");
    if (!["S", "M", "L"].includes(size)) return invalid(`Size must be S, M or L (got "${rawSize}")`);
    if (!labelName && !studentNumber) return invalid(terms("Needs a student ID or a name"));
    if (notes.length > 280) return invalid("Notes are longer than 280 characters");

    if (existing.has(trackingNumber)) return { ...base, outcome: "duplicate", reason: "Already registered" };
    const first = seen.get(trackingNumber);
    if (first) return { ...base, outcome: "duplicate", reason: `Repeats line ${first}` };
    seen.set(trackingNumber, base.line);

    const match = matchStudent(data.students, studentNumber, labelName);
    const courierNote = rawCourier && courier === "Other" ? `Unknown courier "${rawCourier}" recorded as Other` : undefined;
    if (match.student) {
      const reason = [match.warning, courierNote].filter(Boolean).join("; ") || undefined;
      return { ...base, outcome: "imported", studentId: match.student.id, studentName: match.student.name, reason };
    }
    return { ...base, outcome: "exception", reason: match.reason };
  });
  return { ok: true, value: { rows, summary: summarise(rows) } };
}

/** The note stored with an imported parcel: the file's own note, then why it needs checking. */
export const importNotes = (row: ImportRow): string | undefined =>
  [row.notes, row.outcome === "exception" ? `CSV import exception: ${row.reason}` : undefined].filter(Boolean).join(" · ").slice(0, 280) || undefined;

// ----------------------------------------------------------------- commit

/**
 * Registers every importable row in one atomic operation. Matched rows are
 * assigned to their student; exceptions are registered unmatched. Duplicates
 * and invalid rows are skipped. Notes from the file are kept on the parcel.
 */
export function importParcels(input: DemoData, csv: string, centreId: ID, ctx: EngineContext): Result<{ data: DemoData; report: ImportReport }> {
  const plan = planImport(input, csv);
  if (!plan.ok) return plan;
  if (!input.centres.some((c) => c.id === centreId)) return { ok: false, error: { code: "VALIDATION", message: "Choose a valid collection centre." } };

  let data = input;
  const rows: ImportRow[] = [];
  for (const row of plan.value.rows) {
    if (row.outcome === "duplicate" || row.outcome === "invalid") {
      rows.push(row);
      continue;
    }
    const res = registerParcel(
      data,
      {
        trackingNumber: row.trackingNumber,
        courier: row.courier,
        size: row.size,
        studentId: row.studentId,
        labelName: row.labelName || row.studentName || tt`Student ID ${row.studentNumber}`,
        collectionCentreId: centreId,
        notes: importNotes(row),
      },
      ctx,
    );
    if (!res.ok) {
      rows.push({ ...row, outcome: "invalid", studentId: null, reason: res.error.message });
      continue;
    }
    data = res.value.data;
    rows.push({ ...row, parcelId: res.value.parcel.id });
  }
  const summary = summarise(rows);
  if (summary.imported + summary.exception > 0) {
    data.audit.unshift({
      id: ctx.id("a"),
      at: ctx.now().toISOString(),
      actorId: ctx.actorId,
      action: "parcel.bulk_imported",
      detail: `CSV import: ${summary.imported} matched, ${summary.exception} to exceptions, ${summary.duplicate} duplicates and ${summary.invalid} invalid rows skipped`,
    });
  }
  return { ok: true, value: { data, report: { rows, summary } } };
}
