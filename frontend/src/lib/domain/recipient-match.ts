import type { Student } from "../types";

export type MatchStatus = "verified" | "likely" | "ambiguous" | "conflict" | "unknown" | "none";
export type MatchReason = "reference_matched" | "student_id_matched" | "email_matched" | "unique_name" | "multiple_names" | "no_name_match"
  | "identifier_unknown" | "identifier_ineligible" | "reference_retired" | "not_a_reference" | "name_conflict" | "identifiers_disagree" | "no_details";
export interface RecipientMatch {
  status: MatchStatus;
  via?: "reference" | "student_id" | "email" | "name";
  reason: MatchReason;
  student?: { id: string; name: string; studentNumber: string };
  evidence?: { method: "delivery_reference_on_label" | "student_id_on_label" | "university_email_on_label"; labelIdentifier: string };
}

/**
 * What the identifier printed on a label looks like. One field accepts any of the three; the server
 * re-checks whatever is sent. Priority on the server: reference, then student ID, then email, then name.
 */
export function classifyIdentifier(raw: string): { reference?: string; studentId?: string; email?: string } {
  const v = raw.trim();
  if (!v) return {};
  if (/^m2g[\s-]?/i.test(v)) return { reference: v };
  if (v.includes("@")) return { email: v };
  return { studentId: v };
}

export const normalizeName = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[.,']/g, " ").replace(/\s+/g, " ").trim();
const normId = (v: string) => v.trim().toUpperCase().replace(/[\s-]+/g, "");

/**
 * The same rules as the PostgreSQL resolver, for the demo and the SQLite API (neither has delivery references): an identifier
 * that matches one student is verified unless the label name disagrees; a name alone is only "likely".
 */
export function localMatch(students: Student[], labelName: string, identifier: string): RecipientMatch {
  const label = normalizeName(labelName);
  const nameOk = (s: Student) => label.length < 2 || [s.name, s.preferredName].some((n) => n && normalizeName(n) === label);
  const id = classifyIdentifier(identifier);
  const pick = (s: Student) => ({ id: s.id, name: s.name, studentNumber: s.studentNumber });
  if (id.reference) return { status: "unknown", via: "reference", reason: "identifier_unknown" };
  if (id.studentId || id.email) {
    const via = id.studentId ? "student_id" : "email";
    const hits = students.filter((s) => (id.studentId ? normId(s.studentNumber) === normId(id.studentId) : s.email.toLowerCase() === id.email!.toLowerCase()));
    if (hits.length !== 1) return { status: "unknown", via, reason: "identifier_unknown" };
    if (!nameOk(hits[0])) return { status: "conflict", via, reason: "name_conflict", student: pick(hits[0]) };
    return { status: "verified", via, reason: via === "student_id" ? "student_id_matched" : "email_matched", student: pick(hits[0]), evidence: { method: id.studentId ? "student_id_on_label" : "university_email_on_label", labelIdentifier: identifier.trim() } };
  }
  if (label.length < 2) return { status: "none", reason: "no_details" };
  const hits = students.filter((s) => normalizeName(s.name) === label);
  if (hits.length === 1) return { status: "likely", via: "name", reason: "unique_name", student: pick(hits[0]) };
  return hits.length > 1 ? { status: "ambiguous", via: "name", reason: "multiple_names" } : { status: "unknown", via: "name", reason: "no_name_match" };
}
