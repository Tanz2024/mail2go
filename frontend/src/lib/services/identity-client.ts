import { startAuthentication, startRegistration, browserSupportsWebAuthn } from "@simplewebauthn/browser";
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import type { Result } from "@/lib/types";
import { completeSso, requestJson } from "./api-client";

/** Client for Mail2Go ID (/api/id). Passkey ceremonies run in the browser; the server verifies everything. */

const attempt = async <T,>(work: () => Promise<T>): Promise<Result<T>> => {
  try { return { ok: true, value: await work() }; }
  catch (e) {
    const err = e as { error?: { code: string; message: string }; message?: string; name?: string };
    // The browser's own passkey prompt was cancelled or timed out.
    if (err?.name === "NotAllowedError") return { ok: false, error: { code: "VALIDATION", message: "The passkey request was cancelled or timed out. Try again." } };
    return { ok: false, error: err?.error ?? { code: "ERROR", message: err?.message ?? "Something went wrong." } } as Result<T>;
  }
};
const post = <T,>(path: string, body: unknown = {}) => requestJson<T>(path, { method: "POST", body: JSON.stringify(body) });

export interface IdConfig { enabled: boolean; google: boolean }
export interface LinkPreview { purpose: "id_student_enrollment" | "id_staff_application" | "id_passkey_setup" | "id_recovery"; email: string; studentNumber: string | null; campuses: { id: string; name: string }[] }
export interface Passkey { id: string; name: string; deviceType: string | null; backedUp: boolean | null; createdAt: string; lastUsedAt: string | null }
export interface IdSessionRow { id: string | null; method: string | null; userAgent: string | null; createdAt: string; lastSeenAt: string | null; current: boolean }

export const passkeysSupported = () => typeof window !== "undefined" && browserSupportsWebAuthn();
export const idConfig = () => attempt(() => requestJson<IdConfig>("/id/config"));
export const enrollStudent = (email: string) => attempt(() => post<{ message: string }>("/id/enroll/student", { email }));
export const enrollStaff = (email: string, staffNumber: string) => attempt(() => post<{ message: string }>("/id/enroll/staff", { email, staffNumber }));
export const previewLink = (token: string) => attempt(async () => (await requestJson<{ value: LinkPreview }>(`/id/verify/preview?token=${encodeURIComponent(token)}`)).value);
export const completeStudent = (token: string, displayName: string, campusId: string) => attempt(() => post<{ next: string }>("/id/verify/student", { token, displayName, campusId }));
export const completeStaff = (token: string, displayName: string) => attempt(() => post<{ pending: boolean }>("/id/verify/staff", { token, displayName }));
export const redeemAccountLink = (token: string) => attempt(() => post<{ next: string; recovered: boolean }>("/id/verify/link", { token }));
export const recover = (email: string) => attempt(() => post<{ message: string }>("/id/recover", { email }));
export const listPasskeys = () => attempt(async () => (await requestJson<{ value: Passkey[] }>("/id/passkeys")).value);
export const renamePasskey = (id: string, name: string) => attempt(() => post(`/id/passkeys/${encodeURIComponent(id)}/rename`, { name }));
export const removePasskey = (id: string) => attempt(() => post(`/id/passkeys/${encodeURIComponent(id)}/remove`));
export const listSessions = () => attempt(async () => (await requestJson<{ value: IdSessionRow[] }>("/id/sessions")).value);
export const revokeSession = (id: string) => attempt(() => post(`/id/sessions/${encodeURIComponent(id)}/revoke`));
export const revokeOtherSessions = () => attempt(() => post<{ value: { revoked: number } }>("/id/sessions/revoke-others"));

/** Creates a passkey on this device and saves it to the signed-in account. */
export const createPasskey = (name: string) => attempt(async () => {
  const options = (await post<{ value: PublicKeyCredentialCreationOptionsJSON }>("/id/passkeys/register/options")).value;
  const response = await startRegistration({ optionsJSON: options });
  return (await post<{ value: { id: string; name: string } }>("/id/passkeys/register/verify", { response, name })).value;
});

/** Signs in with any passkey saved on this device (no email typed, nothing to enumerate). */
export const signInWithPasskey = () => attempt(async () => {
  const options = (await post<{ value: PublicKeyCredentialRequestOptionsJSON }>("/id/passkeys/login/options")).value;
  const response = await startAuthentication({ optionsJSON: options });
  const r = await post<{ role: "student" | "staff" }>("/id/passkeys/login/verify", { response });
  const viewer = await completeSso();
  if (!viewer.ok) throw { error: viewer.error };
  return r.role;
});

/** Confirms it's you (step-up) before a sensitive change. */
export const confirmWithPasskey = () => attempt(async () => {
  const options = (await post<{ value: PublicKeyCredentialRequestOptionsJSON }>("/id/reauth/options")).value;
  const response = await startAuthentication({ optionsJSON: options });
  await post("/id/reauth/verify", { response });
});

export interface RecoveryRequest { id: string; requestedAt: string; email: string; name: string | null; centreId: string }
export const listRecoveryRequests = () => attempt(async () => (await requestJson<{ value: RecoveryRequest[] }>("/id/admin/recovery-requests")).value);
/** Approve or decline a staff recovery; asks for the administrator's passkey again if the step-up window lapsed. */
export async function decideRecovery(id: string, approve: boolean) {
  const send = () => attempt(() => post(`/id/admin/recovery-requests/${encodeURIComponent(id)}/decision`, { approve }));
  let r = await send();
  if (!r.ok && (r.error.code as string) === "REAUTH_REQUIRED") {
    const confirmed = await confirmWithPasskey();
    r = confirmed.ok ? await send() : { ok: false, error: confirmed.error };
  }
  return r;
}

// ---------------------------------------------------------------- passwordless sign-in (email code)

export interface AuthMethods { otp: boolean; passkeys: boolean; google: boolean; sso: boolean; legacyPassword: boolean; /** Absent on the SQLite server. */ features?: ("claims" | "centres")[] }
export interface CodeRequested { message: string; challengeId: string; expiresInSeconds: number; resendAfterSeconds: number }
export interface CodeVerified { role: "student" | "staff"; next: string; needsCentre: boolean; onboarding: boolean; offerPasskey: boolean; firstSignIn: boolean }
export interface StaffCentre { id: string; name: string; campusName: string }

export const authMethods = () => attempt(() => requestJson<AuthMethods>("/auth/methods"));
/** Always the same reply for eligible and ineligible identities; only throttling is reported. */
export const requestSignInCode = (email: string, identityNumber?: string, expectedRole?: "student" | "staff") => attempt(() => post<CodeRequested>("/auth/otp/request", { email, ...(identityNumber ? { identityNumber } : {}), ...(expectedRole ? { expectedRole } : {}) }));
/** The API sets the HttpOnly session cookie; the viewer is then loaded like any other sign-in. */
export const verifySignInCode = (challengeId: string, code: string) => attempt(async () => {
  const r = await post<CodeVerified>("/auth/otp/verify", { challengeId, code });
  const viewer = await completeSso();
  if (!viewer.ok) throw { error: viewer.error };
  return r;
});
export const listStaffCentres = () => attempt(async () => (await requestJson<{ value: { centres: StaffCentre[]; currentCentreId: string | null } }>("/staff/centres")).value);
export const chooseStaffCentre = (centreId: string) => attempt(() => post("/staff/centre", { centreId }));
