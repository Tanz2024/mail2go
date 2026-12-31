import { createSeedData } from "@/lib/demo/seed";
import { BATCH_LABEL_NAME, batchCsv, importParcels, parseCsv, planImport } from "@/lib/domain/import";
import type { EngineContext } from "@/lib/domain/engine";

let n = 0;
const ctx: EngineContext = { now: () => new Date("2026-03-01T09:00:00Z"), id: (p) => `${p}-${++n}`, code: () => "UM-TEST-0001", actorId: "staff-rahman" };
const data = () => createSeedData(new Date("2026-03-01T08:00:00Z"));

const HEADER = "tracking_number,courier,size,student_id,name,notes";
const csv = (...rows: string[]) => [HEADER, ...rows].join("\n");

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, CRLF, BOM and blank lines", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n1,2')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["1", "2"]]);
  });
  it("detects semicolon-delimited files (Excel in some locales)", () => {
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("planImport", () => {
  it("matches by student ID first", () => {
    const r = planImport(data(), csv("NEW000000001,Pos Laju,S,2023456789,,"));
    expect(r.ok && r.value.rows[0]).toMatchObject({ outcome: "imported", studentId: "stu-aina", line: 2 });
  });

  it("never matches on a name alone, even a unique full name (it goes to Exceptions to verify)", () => {
    const r = planImport(data(), csv("NEW000000002,J&T Express,M,,NUR AINA SOFEA AZMAN,"));
    expect(r.ok && r.value.rows[0]).toMatchObject({ outcome: "exception", studentId: null, courier: "J&T Express", reason: expect.stringContaining("name only") });
  });

  it("sends an ID whose label name contradicts the record to Exceptions (possible typo for someone else's ID)", () => {
    const r = planImport(data(), csv("NEW000000003,Pos Laju,S,2023456789,Daniel Lim,"));
    expect(r.ok && r.value.rows[0]).toMatchObject({ outcome: "exception", studentId: null, reason: expect.stringContaining("different name") });
  });

  it("routes unknown IDs, unknown names, single first names and ambiguous names to exceptions", () => {
    const d = data();
    d.students.push({ ...d.students.find((s) => s.id === "stu-daniel")!, id: "stu-daniel-2", studentNumber: "2025000001", email: "x@y" });
    const r = planImport(d, csv("NEW000000004,,S,9999999999,,", "NEW000000005,,S,,Somebody Unknown,", "NEW000000006,,S,,Aina,", "NEW000000007,,S,,Daniel Lim Wei Jie,", "NEW000000008,,S,9999999999,Nur Aina Sofea,"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.rows.map((x) => x.outcome)).toEqual(["exception", "exception", "exception", "exception", "exception"]);
    expect(r.value.rows[0].reason).toMatch(/No student with ID 9999999999/);
    expect(r.value.rows[3].reason).toMatch(/2 students share this name/);
    // A wrong ID is never silently overridden by a name guess.
    expect(r.value.rows[4].reason).toMatch(/No student with ID 9999999999; name only/);
  });

  it("flags duplicates already registered and repeated in the file (normalised)", () => {
    const r = planImport(data(), csv("MY123456789,,S,2023456789,,", "NEW000000009,,S,2023456789,,", "new-0000 00009,,S,2023456789,,"));
    expect(r.ok && r.value.rows.map((x) => [x.outcome, x.reason])).toEqual([
      ["duplicate", "Already registered"],
      ["imported", undefined],
      ["duplicate", "Repeats line 3"],
    ]);
  });

  it("marks invalid rows with a reason", () => {
    const r = planImport(data(), csv(",,S,2023456789,,", "ABC,,S,2023456789,,", "NEW000000010,,XL,2023456789,,", "NEW000000011,,S,,,"));
    expect(r.ok && r.value.rows.map((x) => x.outcome)).toEqual(["invalid", "invalid", "invalid", "invalid"]);
    expect(r.ok && r.value.summary).toMatchObject({ total: 4, invalid: 4 });
  });

  it("rejects files without the required columns or with too many rows", () => {
    expect(planImport(data(), "courier,name\nPos Laju,Aina")).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(planImport(data(), "tracking_number,courier\nNEW1,Pos Laju")).toMatchObject({ ok: false });
    expect(planImport(data(), HEADER)).toMatchObject({ ok: false });
    const big = csv(...Array.from({ length: 501 }, (_, i) => `BULK${String(i).padStart(8, "0")},,S,2023456789,,`));
    expect(planImport(data(), big)).toMatchObject({ ok: false, error: { message: expect.stringContaining("500") } });
  });

  it("does not modify data", () => {
    const d = data();
    const before = JSON.stringify(d);
    planImport(d, csv("NEW000000012,,S,2023456789,,"));
    expect(JSON.stringify(d)).toBe(before);
  });
});

describe("importParcels", () => {
  it("registers matched rows to students and exceptions as unmatched parcels, skipping the rest", () => {
    const d = data();
    const res = importParcels(d, csv("IMP000000001,Pos Laju,S,2023456789,,Fragile", "IMP000000002,,M,,Nobody Here,", "MY123456789,,S,2023456789,,", ",,S,,,"), "centre-angsana", ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { data: out, report } = res.value;
    expect(report.summary).toEqual({ total: 4, imported: 1, exception: 1, duplicate: 1, invalid: 1 });

    const matched = out.parcels.find((p) => p.trackingNumber === "IMP000000001")!;
    expect(matched).toMatchObject({ studentId: "stu-aina", status: "received", notes: "Fragile", collectionCentreId: "centre-angsana" });
    const exception = out.parcels.find((p) => p.trackingNumber === "IMP000000002")!;
    expect(exception).toMatchObject({ studentId: null, labelName: "Nobody Here", notes: expect.stringContaining("CSV import exception") });
    expect(out.parcels).toHaveLength(d.parcels.length + 2);

    // Matched students are told the parcel arrived (not that it's ready); a bulk audit entry is written.
    expect(out.notifications.some((x) => x.parcelId === matched.id && x.kind === "received")).toBe(true);
    expect(out.audit[0]).toMatchObject({ action: "parcel.bulk_imported", actorId: "staff-rahman" });
    expect(report.rows[0].parcelId).toBe(matched.id);
  });

  it("writes nothing when every row is skipped", () => {
    const d = data();
    const res = importParcels(d, csv("MY123456789,,S,2023456789,,"), "centre-angsana", ctx);
    expect(res.ok && res.value.data).toBe(d);
    expect(res.ok && res.value.data.audit[0]?.action).not.toBe("parcel.bulk_imported");
  });
});

describe("batch barcode intake", () => {
  it("builds a CSV the import accepts, and every scanned parcel goes to Exceptions", () => {
    const r = planImport(data(), batchCsv(["BATCH0000001", "BATCH0000002"], "J&T Express", "S"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.summary).toMatchObject({ total: 2, exception: 2, imported: 0 });
    expect(r.value.rows[0]).toMatchObject({ trackingNumber: "BATCH0000001", courier: "J&T Express", size: "S", studentId: null, labelName: BATCH_LABEL_NAME, reason: expect.stringContaining("Batch scan") });
  });

  it("registers the batch unmatched and skips labels already registered", () => {
    const seeded = data();
    const existing = seeded.parcels[0].trackingNumber;
    const r = importParcels(seeded, batchCsv(["BATCH0000003", existing], "Other", "M"), seeded.parcels[0].collectionCentreId, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.report.summary).toMatchObject({ exception: 1, duplicate: 1, imported: 0 });
    const saved = r.value.data.parcels.find((p) => p.trackingNumber === "BATCH0000003");
    expect(saved).toMatchObject({ studentId: null, labelName: BATCH_LABEL_NAME, status: "received" });
  });
});
