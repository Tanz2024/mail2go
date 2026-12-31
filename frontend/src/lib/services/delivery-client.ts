import type { Result } from "@/lib/types";
import type { RecipientMatch } from "@/lib/domain/recipient-match";
import { requestJson } from "./api-client";

/** Live API only (PostgreSQL runtime): delivery references, intake lookup and ownership claims. */

const attempt = async <T,>(work: () => Promise<T>): Promise<Result<T>> => {
  try { return { ok: true, value: await work() }; }
  catch (e) { const err = e as { error?: { code: string; message: string }; message?: string }; return { ok: false, error: err?.error ?? { code: "NETWORK", message: err?.message ?? "Something went wrong." } } as Result<T>; }
};
const post = <T,>(path: string, body: unknown = {}) => requestJson<T>(path, { method: "POST", body: JSON.stringify(body) });

export interface DeliveryDetails { reference: string; name: string; campus: string | null; centres: { id: string; name: string; address: string; hours: string }[] }
export interface MyClaim { id: string; trackingLast4: string; courier: string | null; status: "invited" | "pending" | "more_info" | "approved" | "rejected"; decisionNote: string | null; createdAt: string }
export type { MatchReason, MatchStatus, RecipientMatch } from "@/lib/domain/recipient-match";
export interface ResolveResult {
  match: RecipientMatch;
  /** False when this server has no ownership-confirmation emails (SQLite runtime). */
  confirmationEmail?: boolean;
  nameMatches: number;
  candidate?: { id: string; name: string; studentNumber: string };
  reference?: { status: "matched" | "not_a_reference" | "unknown" | "retired" | "ineligible" | "name_conflict"; student?: { id: string; name: string; studentNumber: string } };
}
export interface StaffClaim {
  id: string; status: "pending" | "more_info"; evidenceType: string; evidenceNote: string | null; evidenceFingerprint: string; courier: string | null; createdAt: string;
  parcelId: string; trackingNumber: string; labelName: string; parcelStatus: string; currentStudentId: string | null;
  studentId: string; studentName: string | null; studentNumber: string; openClaimsForParcel: number;
}

export const deliveryDetails = () => attempt(async () => (await requestJson<{ value: DeliveryDetails }>("/student/delivery-details")).value);
export const myClaims = () => attempt(async () => (await requestJson<{ value: MyClaim[] }>("/student/claims")).value);
export interface RecoveryResult { state: "unmatched" | "not_found" | "ambiguous"; parcelStatus?: string; centre?: { name: string; address: string; hours: string } }
export const lookupStudentTracking = (trackingNumber: string) => attempt(async () => (await post<{ value: RecoveryResult }>("/student/tracking-recovery", { trackingNumber })).value);
export const submitClaim = (input: { trackingNumber: string; courier?: string; evidenceType: string; evidenceReference: string; note?: string }) =>
  attempt(async () => (await post<{ value: { claimId: string; message: string } }>("/student/claims", input)).value);
export const resolveRecipient = (input: { labelName?: string; reference?: string; studentId?: string; email?: string }) => attempt(async () => (await post<{ value: ResolveResult }>("/staff/recipients/resolve", input)).value);
export const staffClaims = () => attempt(async () => (await requestJson<{ value: StaffClaim[] }>("/staff/claims")).value);
export interface LikelyMatch { parcelId: string; trackingNumber: string; labelName: string; parcelStatus: string; receivedAt: string; candidateId: string; candidateName: string | null; studentNumber: string; claimStatus: string | null }
export const likelyMatches = () => attempt(async () => (await requestJson<{ value: LikelyMatch[] }>("/staff/likely-matches")).value);
export const sendNameConfirmation = (parcelId: string, candidateId: string) => attempt(async () => (await post<{ value: { claimId: string; status: string; message?: string } }>(`/staff/parcels/${encodeURIComponent(parcelId)}/name-confirmation`, { candidateId })).value);
export const decideClaim = (id: string, body: { decision: "approve"; recordVerified: boolean; reason?: string } | { decision: "reject" | "more_info"; note: string }) =>
  attempt(async () => (await post<{ value: { status: string } }>(`/staff/claims/${encodeURIComponent(id)}/decision`, body)).value);
