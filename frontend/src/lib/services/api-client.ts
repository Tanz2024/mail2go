import { terms } from "../organization";
import type { DemoData, DomainError, ID, Result, Role } from "@/lib/types";

/**
 * Same-origin by default: Next proxies /api to the UniMail API (see next.config.ts), so the
 * HttpOnly session cookie is first-party. Set NEXT_PUBLIC_UNIMAIL_API_URL only to bypass the proxy.
 */
const API_URL = process.env.NEXT_PUBLIC_UNIMAIL_API_URL || "/api";
const SESSION_KEY = "unimail-session";

export interface Viewer {
  role: Role;
  /** Student signed in through the institutional provider but has not finished first-time setup. */
  onboarding?: boolean;
  /** Domain id of the signed-in student or staff member. */
  subjectId: ID;
  email: string;
  name: string;
  expiresAt: string;
}

export interface Scoped {
  viewer: Viewer;
  snapshot: DemoData;
}

/**
 * What the browser keeps: only who is signed in (for routing and the UI). The session
 * itself lives in an HttpOnly cookie that page scripts can't read.
 */
interface StoredSession {
  viewer: Viewer;
}

export type AuthFailure = "SESSION_EXPIRED" | "UNAUTHORIZED";
type AuthListener = (reason: AuthFailure) => void;
const listeners = new Set<AuthListener>();

/** Notified when any request finds the session missing or expired. */
export function onAuthFailure(fn: AuthListener) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Ends this tab's signed-in view: used when the session disappeared (e.g. another tab got a 401 or signed out). */
export function reportSignedOut(reason: AuthFailure = "UNAUTHORIZED") {
  saveSession(null);
  for (const fn of listeners) fn(reason);
}

/** The localStorage key holding the signed-in viewer, shared by all tabs. */
export const SESSION_STORAGE_KEY = SESSION_KEY;

export function getSession(): StoredSession | null {
  if (typeof window === "undefined") return null;
  try {
    const s = JSON.parse(window.localStorage.getItem(SESSION_KEY) ?? "null") as (StoredSession & { token?: string }) | null;
    if (!s?.viewer) return null;
    // Sessions from before cookie auth stored a bearer token here: drop them (sign in again).
    if (s.token) {
      window.localStorage.removeItem(SESSION_KEY);
      return null;
    }
    return { viewer: s.viewer };
  } catch {
    return null;
  }
}

export function sessionExpired(s: StoredSession | null = getSession()) {
  return !!s && Date.parse(s.viewer.expiresAt) <= Date.now();
}

function saveSession(s: StoredSession | null) {
  try {
    if (s) window.localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else window.localStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage unavailable: session lasts for this page only */
  }
}

/** Demo login uses the same server session contract; production screens do not call this directly. */
export function saveViewerSession(viewer: Viewer) { saveSession({ viewer }); }

export class ApiError extends Error {
  constructor(public readonly error: DomainError, public readonly status: number) {
    super(error.message);
  }
}

const csrfToken = () => document.cookie.split("; ").find((c) => c.startsWith("unimail_csrf="))?.slice("unimail_csrf=".length);

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const unsafe = !!init?.method && init.method !== "GET";
  const csrf = unsafe ? csrfToken() : undefined;
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      credentials: "include",
      headers: {
        "content-type": "application/json",
        "x-unimail-client": "web",
        ...(csrf ? { "x-csrf-token": decodeURIComponent(csrf) } : {}),
        ...init?.headers,
      },
    });
  } catch {
    throw new ApiError({ code: "NETWORK", message: terms("Can't reach the UniMail server. Check your connection and try again.") }, 0);
  }
  const body = (await response.json().catch(() => null)) as { error?: DomainError; message?: string } | null;
  if (!response.ok) {
    const error: DomainError = body?.error ?? { code: response.status === 401 ? "UNAUTHORIZED" : "NETWORK", message: body?.message ?? `Request failed (${response.status}).` };
    if (response.status === 401 && path !== "/auth/login" && path !== "/staff/pickup/verify") {
      saveSession(null);
      for (const fn of listeners) fn(error.code === "SESSION_EXPIRED" ? "SESSION_EXPIRED" : "UNAUTHORIZED");
    }
    throw new ApiError(error, response.status);
  }
  return body as T;
}

/** Raw contract helper for API-backed repositories that already expose typed domain responses. */
export const requestJson = <T>(path: string, init?: RequestInit) => request<T>(path, init);

const toError = (e: unknown): DomainError =>
  e instanceof ApiError ? e.error : { code: "NETWORK", message: e instanceof Error ? e.message : "Something went wrong." };

export async function login(email: string, password: string, expectedRole?: Role): Promise<Result<Scoped>> {
  try {
    const r = await request<Scoped & { token?: string }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password, ...(expectedRole ? { role: expectedRole } : {}) }) });
    saveSession({ viewer: r.viewer });
    return { ok: true, value: { viewer: r.viewer, snapshot: r.snapshot } };
  } catch (e) {
    return { ok: false, error: toError(e) };
  }
}

export async function requestPasswordReset(email: string): Promise<Result<{ message: string }>> {
  try {
    return { ok: true, value: await request<{ message: string }>("/auth/password-reset/request", { method: "POST", body: JSON.stringify({ email }) }) };
  } catch (e) {
    return { ok: false, error: toError(e) };
  }
}

export async function confirmPasswordReset(token: string, password: string): Promise<Result<{ message: string }>> {
  try {
    return { ok: true, value: await request<{ message: string }>("/auth/password-reset/confirm", { method: "POST", body: JSON.stringify({ token, password }) }) };
  } catch (e) {
    return { ok: false, error: toError(e) };
  }
}

export async function logout() {
  try {
    // Always ask the server: it revokes the session and clears the cookies.
    await request("/auth/logout", { method: "POST" });
  } catch {
    /* the local session is dropped either way */
  } finally {
    saveSession(null);
  }
}

export async function fetchSnapshot(): Promise<Scoped> {
  return request<Scoped>("/snapshot");
}

/** Change marker for the signed-in view; null when the API doesn't offer one (SQLite runtime). */
export async function fetchSyncVersion(): Promise<string | null> {
  const res = await fetch(`${API_URL}/sync/version`, { credentials: "include", cache: "no-store" });
  if (res.status === 404) return null;
  if (res.status === 401) { reportSignedOut(); throw new Error("Your session has ended."); }
  if (!res.ok) throw new Error("Couldn't check for updates.");
  return ((await res.json()) as { version: string }).version;
}

export interface StaffParcelSearchRow {
  id: string;
  trackingNumber: string;
  labelName: string;
  recipient: string | null;
  status: string;
  location: string | null;
  receivedAt: string;
  readyAt: string | null;
  updatedAt: string;
}

/** Centre-scoped, bounded search; the inventory is never returned for a query. */
export async function searchStaffParcels(query: string, status?: string, limit = 25): Promise<StaffParcelSearchRow[]> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  if (status && status !== "active") params.set("status", status);
  return request<StaffParcelSearchRow[]>(`/staff/parcels/search?${params.toString()}`);
}

/** POSTs a mutation. Successful responses carry the caller's fresh snapshot. */
export async function mutate<T>(path: string, body: unknown = {}): Promise<Result<T> & { scoped?: Scoped }> {
  try {
    const r = await request<{ value: T } & Scoped>(path, { method: "POST", body: JSON.stringify(body) });
    return { ok: true, value: r.value, scoped: r.snapshot ? { viewer: r.viewer, snapshot: r.snapshot } : undefined };
  } catch (e) {
    return { ok: false, error: toError(e) };
  }
}

export interface AuditEntry {
  id: string;
  at: string;
  actorId: string;
  action: string;
  parcelId?: string;
  detail: string;
}

export interface OutboxEntry {
  id: string;
  notificationId: string;
  recipient: string;
  subject: string;
  status: "pending" | "sent" | "failed";
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  /** When a failed send will be retried (backoff), if pending. */
  nextAttemptAt?: string | null;
}

export const listAudit = (parcelId?: ID) => request<AuditEntry[]>(`/staff/audit${parcelId ? `?parcelId=${encodeURIComponent(parcelId)}` : ""}`);
export const listOutbox = () => request<OutboxEntry[]>("/staff/notifications/outbox");

/** Public tracking lookup (no sign-in): resolves if the tracking number is registered. */
export const lookupTracking = (tracking: string) =>
  request<{ trackingNumber: string; status: string; ownerVerified?: boolean }>(`/tracking/${encodeURIComponent(tracking.trim())}`);

export const ssoConfig = () => request<{ enabled: boolean; label: string }>("/auth/sso/config");
export const ssoStartUrl = (next: string) => `${API_URL}/auth/sso/start?next=${encodeURIComponent(next)}`;

export const googleAuthConfig = () => request<{ enabled: boolean; label: string }>("/auth/google/config");
export const googleStartUrl = (next: string) => `${API_URL}/auth/google/start?next=${encodeURIComponent(next)}`;
/** Uses the emailed token to connect Google sign-in to an existing account; the API sets the session cookie. */
export async function confirmGoogleLink(token: string): Promise<Result<{ message: string; role?: Role; onboarding?: boolean }>> {
  try {
    return { ok: true, value: await request<{ message: string; role?: Role; onboarding?: boolean }>("/auth/google/confirm-link", { method: "POST", body: JSON.stringify({ token }) }) };
  } catch (e) {
    return { ok: false, error: toError(e) };
  }
}

/** Finishes SSO: the API already set the session cookie; load who it belongs to. */
export async function completeSso(): Promise<Result<Viewer>> {
  try {
    const res = await fetch(`${API_URL}/auth/me`, { credentials: "include" });
    if (!res.ok) return { ok: false, error: { code: "UNAUTHORIZED", message: terms("University sign-in could not be completed. Please try again.") } };
    const viewer = (await res.json()) as Viewer;
    saveSession({ viewer });
    return { ok: true, value: viewer };
  } catch {
    return { ok: false, error: { code: "NETWORK", message: terms("Can't reach the UniMail server.") } };
  }
}

type PageParams = Record<string, string | number | undefined>;
const qs = (p: PageParams) => new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString();

/** One page of centre-scoped handover history (server-side filter, sort and paging). */
export const fetchCollectionsPage = (p: { q?: string; method?: string; page?: number; pageSize?: number }) =>
  request<import("@/lib/domain/history").Page<import("@/lib/domain/history").CollectionRow>>(`/staff/collections?${qs(p)}`);

/** One page of centre-scoped audit history (server-side filter, sort and paging). */
export const fetchActivityPage = (p: { q?: string; action?: string; page?: number; pageSize?: number }) =>
  request<import("@/lib/domain/history").Page<import("@/lib/domain/history").ActivityRow>>(`/staff/activity?${qs(p)}`);

// ------------------------------------------------------------------ administration (permission-scoped on the server)

/** GET/PUT/POST to an /admin route; the server checks every permission and scope. */
export async function adminRequest<T>(path: string, init?: { method?: "GET" | "POST" | "PUT"; body?: unknown }): Promise<Result<T>> {
  try {
    const r = await request<{ ok?: boolean; value?: T } & T>(`/admin${path}`, { method: init?.method ?? "GET", body: init?.body === undefined ? undefined : JSON.stringify(init.body) });
    return { ok: true, value: (r && typeof r === "object" && "value" in r ? r.value : r) as T };
  } catch (e) {
    return { ok: false, error: toError(e) };
  }
}

/** Downloads an authorised export (CSV) through the same-origin session. */
export async function adminDownload(path: string): Promise<Result<{ filename: string; blob: Blob }>> {
  try {
    const res = await fetch(`${API_URL}/admin${path}`, { credentials: "include", headers: { "x-unimail-client": "web" } });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: DomainError } | null;
      return { ok: false, error: body?.error ?? { code: "NETWORK", message: `Export failed (${res.status}).` } };
    }
    const disposition = res.headers.get("content-disposition") ?? "";
    return { ok: true, value: { filename: /filename="([^"]+)"/.exec(disposition)?.[1] ?? "unimail-export.csv", blob: await res.blob() } };
  } catch (e) {
    return { ok: false, error: toError(e) };
  }
}

export interface AdminAccess {
  accountId: string;
  /** Permission → centres it covers. Absent permission = not granted. */
  permissions: Partial<Record<import("@/lib/domain/permissions").Permission, string[]>>;
  grants: { permission: string; scopeType: string; scopeId: string }[];
  dataClassification: "synthetic" | "operational";
  centres: { id: string; name: string; campusId?: string }[];
  campuses: { id: string; name: string }[];
  /** Permissions whose admin sections this backend doesn't serve yet (shown as unavailable, never as an error). */
  unavailable?: string[];
}

export const fetchAdminAccess = () => adminRequest<AdminAccess>("/me");

/** No-QR exception handover (requires the pickup.exception permission). */
export async function exceptionHandover(input: { parcelId: string; identityConfirmed: boolean; identityMethod: "student_id_card" | "mobile_student_id"; idLast4: string; reason: string }) {
  return mutate<{ record: import("@/lib/types").CollectionRecord }>("/staff/pickup/exception", input);
}

// ---- Verified open registration and staff access (PostgreSQL runtime)

export interface CampusChoice { id: string; name: string }
export interface OnboardingState { email: string; displayName: string; studentNumber: string; campusId: string | null; onboarded: boolean; campuses: CampusChoice[] }
export interface StaffAccessRequest { id: string; email: string; name: string | null; createdAt: string }

async function attempt<T>(work: () => Promise<T>): Promise<Result<T>> {
  try { return { ok: true, value: await work() }; } catch (e) { return { ok: false, error: toError(e) }; }
}

export const requestStudentRegistration = (email: string) =>
  attempt(() => request<{ message: string }>("/auth/register/student", { method: "POST", body: JSON.stringify({ email }) }));
export const previewRegistration = (token: string) =>
  attempt(async () => (await request<{ value: { email: string; studentNumber: string | null; campuses: CampusChoice[] } }>(`/auth/register/verify?token=${encodeURIComponent(token)}`)).value);
export const completeRegistration = (input: { token: string; password: string; displayName: string; campusId: string }) =>
  attempt(() => request<{ message: string }>("/auth/register/complete", { method: "POST", body: JSON.stringify(input) }));
export const getOnboarding = () => attempt(async () => (await request<{ value: OnboardingState }>("/student/onboarding")).value);
export const saveOnboarding = (input: { displayName: string; campusId: string }) =>
  attempt(async () => (await request<{ value: OnboardingState }>("/student/onboarding", { method: "POST", body: JSON.stringify(input) })).value);
export const listStaffAccessRequests = () => attempt(async () => (await request<{ value: StaffAccessRequest[] }>("/admin/staff-requests")).value);
export const decideStaffAccessRequest = (id: string, decision: { approve: true; centreId: string; role: "counter_staff" | "supervisor"; permissions: string[] } | { approve: false; note?: string }) =>
  attempt(() => request<{ ok: true }>(`/admin/staff-requests/${encodeURIComponent(id)}/decision`, { method: "POST", body: JSON.stringify(decision) }));
