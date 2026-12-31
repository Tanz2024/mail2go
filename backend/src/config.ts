import { resolve } from "node:path";
import { organization, terms } from "../../frontend/src/lib/organization";
import { DEFAULT_OTP_SECRET, DEFAULT_SEED_PASSWORD, secureCookiesByDefault } from "./settings";

const num = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const production = process.env.NODE_ENV === "production";
const list = (value: string | undefined) => (value ?? "").split(",").map((v) => v.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);

// ---- who may sign in: email domains, or an exact address rule when an id number is part of the address
const memberDomains = list(process.env.UNIMAIL_MEMBER_EMAIL_DOMAINS);
const staffDomains = list(process.env.UNIMAIL_STAFF_EMAIL_DOMAINS);
/** "anything@one-of-these-domains"; group 1 is the part before the @. */
const domainRule = (domains: string[]) => (domains.length ? new RegExp(`^([a-z0-9._%+-]+)@(?:${domains.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})$`, "i") : undefined);
const rule = (...values: (string | undefined)[]) => {
  const value = values.find((v) => v?.trim());
  return value ? new RegExp(value, "i") : undefined;
};
const memberRule = process.env.UNIMAIL_STUDENT_EMAIL_PATTERN;
const staffRule = process.env.UNIMAIL_STAFF_EMAIL_PATTERN;

export type MailTransportName = "log" | "webhook" | "resend" | "smtp" | "disabled";

export const config = {
  production,
  demoMode: process.env.UNIMAIL_DEMO_MODE === "true",
  port: num(process.env.API_PORT, 4000),
  host: process.env.API_HOST ?? "127.0.0.1",
  dbPath: resolve(process.env.UNIMAIL_DB ?? "./data/unimail.sqlite"),
  /** Comma-separated list of browser origins allowed to call the API. */
  webOrigins: (process.env.UNIMAIL_WEB_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:3000,http://localhost:3100")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  /** Secure cookies need HTTPS; on by default in production, except on http://localhost. */
  cookieSecure: process.env.UNIMAIL_COOKIE_SECURE ? process.env.UNIMAIL_COOKIE_SECURE === "true" : secureCookiesByDefault(process.env),
  sessionTtlMs: num(process.env.UNIMAIL_SESSION_TTL_MINUTES, 8 * 60) * 60_000,
  /** Default: 1 hour on PostgreSQL, 24 hours on SQLite. The student's page renews an expired QR by itself. */
  credentialTtlMs: num(process.env.UNIMAIL_QR_TTL_MINUTES, process.env.UNIMAIL_RUNTIME_PROVIDER === "postgres" ? 60 : 24 * 60) * 60_000,
  /** Password given to seeded accounts on first boot. Required in production. */
  // Local/demo accounts use a predictable synthetic password only outside production.
  // Production still requires UNIMAIL_SEED_PASSWORD explicitly.
  seedPassword: process.env.UNIMAIL_SEED_PASSWORD || (production ? undefined : DEFAULT_SEED_PASSWORD),
  mail: {
    transport: (process.env.UNIMAIL_MAIL_TRANSPORT ||
      (process.env.UNIMAIL_SMTP_HOST ? "smtp" : process.env.RESEND_API_KEY ? "resend" : process.env.UNIMAIL_MAIL_WEBHOOK_URL ? "webhook" : "log")) as MailTransportName,
    /** Any standard mail server; no paid service is needed. */
    smtp: {
      host: process.env.UNIMAIL_SMTP_HOST?.trim() || undefined,
      port: num(process.env.UNIMAIL_SMTP_PORT, 587),
      /** true = TLS from the first byte (port 465). Otherwise STARTTLS is required unless explicitly waived. */
      secure: process.env.UNIMAIL_SMTP_SECURE === "true",
      allowPlaintext: process.env.UNIMAIL_SMTP_ALLOW_PLAINTEXT === "true",
      user: process.env.UNIMAIL_SMTP_USER || undefined,
      password: process.env.UNIMAIL_SMTP_PASSWORD || undefined,
    },
    resendApiKey: process.env.RESEND_API_KEY,
    /** Overridable for tests; defaults to Resend's public API. */
    resendUrl: process.env.UNIMAIL_RESEND_URL ?? "https://api.resend.com/emails",
    webhookUrl: process.env.UNIMAIL_MAIL_WEBHOOK_URL,
    from: process.env.UNIMAIL_MAIL_FROM || `${organization().appName} <no-reply@parcels.example>`,
    intervalMs: num(process.env.UNIMAIL_MAIL_INTERVAL_MS, 5000),
    maxAttempts: 5,
    /**
     * Beta recipient allow-list for the PostgreSQL worker: comma-separated exact addresses
     * and/or "@domain" entries. In production a real transport with an empty list sends to
     * nobody unless UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS=true is set deliberately.
     */
    recipientAllowlist: (process.env.UNIMAIL_MAIL_RECIPIENT_ALLOWLIST ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean),
    allowAllRecipients: process.env.UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS === "true",
  },
  login: { maxFailures: 5, windowMs: 15 * 60_000 },
  /** University SSO (any OpenID Connect provider: Entra ID, Google Workspace, Okta, Keycloak…). */
  oidc: {
    /** Off unless explicitly enabled; real institutional SSO also needs formal authorisation. */
    enabled: process.env.UNIMAIL_OIDC_ENABLED === "true",
    issuer: process.env.UNIMAIL_OIDC_ISSUER?.replace(/\/$/, ""),
    clientId: process.env.UNIMAIL_OIDC_CLIENT_ID,
    clientSecret: process.env.UNIMAIL_OIDC_CLIENT_SECRET,
    /** Must be registered with the provider, e.g. https://api.example.edu/api/auth/sso/callback */
    redirectUri: process.env.UNIMAIL_OIDC_REDIRECT_URI,
    label: process.env.UNIMAIL_OIDC_LABEL || terms("university account"),
    scope: process.env.UNIMAIL_OIDC_SCOPE ?? "openid email profile",
    /** Optional: require a fresh provider sign-in (seconds since auth_time). */
    maxAuthAgeSeconds: process.env.UNIMAIL_OIDC_MAX_AUTH_AGE_SECONDS ? num(process.env.UNIMAIL_OIDC_MAX_AUTH_AGE_SECONDS, 0) : undefined,
    /** Required `tid` claim (Microsoft Entra directory id). Unset = no tenant pin (non-Entra providers). */
    tenantId: process.env.UNIMAIL_OIDC_TENANT_ID?.trim() || undefined,
  },
  /**
   * Google Workspace institutional sign-in for students AND staff. Off unless explicitly enabled
   * (UNIMAIL_GOOGLE_ENABLED=true) — credentials alone never switch it on.
   */
  google: {
    enabled: process.env.UNIMAIL_GOOGLE_ENABLED === "true",
    clientId: process.env.UNIMAIL_GOOGLE_CLIENT_ID?.trim() || undefined,
    clientSecret: process.env.UNIMAIL_GOOGLE_CLIENT_SECRET?.trim() || undefined,
    redirectUri: process.env.UNIMAIL_GOOGLE_REDIRECT_URI?.trim() || undefined,
    issuer: (process.env.UNIMAIL_GOOGLE_ISSUER?.trim() || "https://accounts.google.com").replace(/\/$/, ""),
    /** Workspace domain (`hd` claim) of student accounts; their address must match studentEmailPattern. */
    studentDomain: (process.env.UNIMAIL_GOOGLE_STUDENT_DOMAIN?.trim() || memberDomains[0] || "").toLowerCase(),
    hostedDomain: (process.env.UNIMAIL_GOOGLE_STUDENT_DOMAIN?.trim() || memberDomains[0] || "").toLowerCase(),
    /** Workspace domain of staff accounts; these may only REQUEST staff access. */
    staffDomain: (process.env.UNIMAIL_GOOGLE_STAFF_DOMAIN?.trim() || staffDomains[0] || "").toLowerCase(),
    /** Student address rule for Google sign-in; group 1 = student number. */
    studentEmailPattern: rule(process.env.UNIMAIL_GOOGLE_STUDENT_EMAIL_PATTERN, memberRule) ?? domainRule(memberDomains.length ? memberDomains : list(process.env.UNIMAIL_GOOGLE_STUDENT_DOMAIN)),
    label: process.env.UNIMAIL_GOOGLE_LABEL ?? "Google",
    scope: process.env.UNIMAIL_GOOGLE_SCOPE ?? "openid email profile",
    /** Demo-only exact Gmail allow-lists. Personal Google accounts are never accepted in production. */
    demoEnabled: process.env.UNIMAIL_DEMO_GOOGLE_ENABLED === "true",
    demoStudentEmails: new Set((process.env.UNIMAIL_DEMO_GOOGLE_STUDENT_EMAILS ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean)),
    demoStaffEmails: new Set((process.env.UNIMAIL_DEMO_GOOGLE_STAFF_EMAILS ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean)),
  },
  /**
   * Verified open registration (PostgreSQL runtime). A student account is created only for an
   * address the provider or a mailbox link has proven, and only if it matches the institution's
   * published student-address rule; the first capture group is the student number.
   * Example (set by the operator, not built in): ^([0-9]{8,12})@student\.example\.edu$
   */
  registration: {
    studentEmailPattern: rule(memberRule) ?? domainRule(memberDomains),
    /** University row that self-registered students and staff requests belong to. */
    universityId: process.env.UNIMAIL_REGISTRATION_UNIVERSITY_ID?.trim() || undefined,
    /** Mailbox-link registration (fallback while institutional SSO consent is pending). */
    mailboxEnabled: process.env.UNIMAIL_STUDENT_MAILBOX_REGISTRATION === "true",
    /** Create student accounts on first verified SSO sign-in. */
    ssoEnabled: process.env.UNIMAIL_STUDENT_SSO_REGISTRATION === "true",
    /** Staff domain rule: verified non-student identities matching this may REQUEST staff access. */
    staffEmailPattern: rule(staffRule) ?? domainRule(staffDomains),
  },
  /** "synthetic" unless the deployment is explicitly authorised to hold real records. */
  dataClassification: (process.env.UNIMAIL_DATA_CLASSIFICATION === "operational" ? "operational" : "synthetic") as "synthetic" | "operational",
  workers: {
    /** Unclaimed-parcel sweep (reminders/escalations only). 0 disables. */
    unclaimedSweepMs: process.env.UNIMAIL_UNCLAIMED_SWEEP_MS !== undefined ? Number(process.env.UNIMAIL_UNCLAIMED_SWEEP_MS) || 0 : 15 * 60_000,
    alertEvaluationMs: process.env.UNIMAIL_ALERT_INTERVAL_MS !== undefined ? Number(process.env.UNIMAIL_ALERT_INTERVAL_MS) || 0 : 60_000,
  },
  /** "log" (structured log lines) or "memory" (tests). External transports need explicit approval. */
  alertTransport: (process.env.UNIMAIL_ALERT_TRANSPORT === "memory" ? "memory" : process.env.UNIMAIL_ALERT_TRANSPORT === "disabled" ? "disabled" : "log") as "log" | "memory" | "disabled",
  /** Seeds synthetic admin grants for the demo supervisor/admin accounts (never in production). */
  seedDemoGrants: process.env.NODE_ENV !== "production" && process.env.UNIMAIL_SEED_DEMO_GRANTS !== "false",
  /**
   * Mail2Go ID: passwordless sign-in with passkeys (WebAuthn). Off unless UNIMAIL_ID_ENABLED=true.
   * The relying-party id must be the web origin's host or a registrable parent of it
   * (e.g. origin https://parcels.example.org → rpId example.org or parcels.example.org).
   */
  id: {
    enabled: process.env.UNIMAIL_ID_ENABLED === "true",
    /** Optional: limit enrolment to these exact addresses (a trial run). Empty = no such limit. */
    pilotAllowedEmails: new Set((process.env.UNIMAIL_ID_PILOT_ALLOWED_EMAILS ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean)),
    rpName: process.env.UNIMAIL_ID_RP_NAME || `${organization().appName} ID`,
    rpId: process.env.UNIMAIL_ID_RP_ID?.trim() || new URL((process.env.UNIMAIL_WEB_URL ?? "http://localhost:3000")).hostname,
    /** Origins allowed in WebAuthn client data; defaults to the web app URL. */
    origins: (process.env.UNIMAIL_ID_ORIGINS ?? process.env.UNIMAIL_WEB_URL ?? "http://localhost:3000").split(",").map((v) => v.trim().replace(/\/$/, "")).filter(Boolean),
    challengeTtlMs: 5 * 60_000,
    /** Inactivity limits; absolute session lifetime stays 8 h. */
    idleMinutes: { student: num(process.env.UNIMAIL_ID_STUDENT_IDLE_MINUTES, 24 * 60), staff: num(process.env.UNIMAIL_ID_STAFF_IDLE_MINUTES, 60) },
    /** A sensitive administrative action needs a passkey check within this many minutes. */
    reauthMinutes: num(process.env.UNIMAIL_ID_REAUTH_MINUTES, 10),
  },
  /**
   * Passwordless sign-in with a six-digit email code, for identities in the authoritative eligibility
   * registry only (migration 0012). Off unless UNIMAIL_OTP_ENABLED=true; with it on, self-registration
   * and staff access requests are closed, because the registry is the only way in.
   */
  otp: {
    enabled: process.env.UNIMAIL_OTP_ENABLED === "true",
    /** Keys the code hashes, rate-limit keys and the outbox ciphertext. Required in production (≥32 chars). */
    secret: process.env.UNIMAIL_OTP_SECRET?.trim() || (production ? undefined : DEFAULT_OTP_SECRET),
    /** Student address rule whose group 1 is the student number. Unset = the registry alone decides. */
    studentEmailPattern: rule(process.env.UNIMAIL_OTP_STUDENT_EMAIL_PATTERN, memberRule),
    /** Staff address rule (operator-confirmed). A matching address still needs a registry record. */
    staffEmailPattern: rule(process.env.UNIMAIL_OTP_STAFF_EMAIL_PATTERN, staffRule) ?? domainRule(staffDomains),
    /** Without a number rule, member addresses must still be in these domains (empty = any address in the registry). */
    memberDomainPattern: domainRule(memberDomains),
    ttlMs: 5 * 60_000,
    maxAttempts: 5,
    resendIntervalMs: num(process.env.UNIMAIL_OTP_RESEND_SECONDS, 60) * 1000,
    perIdentity15m: num(process.env.UNIMAIL_OTP_PER_IDENTITY_15M, 3),
    perIdentity24h: num(process.env.UNIMAIL_OTP_PER_IDENTITY_24H, 5),
    /** Per source address; generous because a whole campus can share one Wi-Fi exit address. */
    perIp15m: num(process.env.UNIMAIL_OTP_PER_IP_15M, 150),
    /** Provider-spend guard: OTP emails per UTC day across the deployment, and the alert fraction. */
    dailyBudget: num(process.env.UNIMAIL_OTP_DAILY_EMAIL_BUDGET, 1000),
    budgetAlertRatio: Math.min(1, num(process.env.UNIMAIL_OTP_BUDGET_ALERT_RATIO, 0.8)),
    lockoutMs: 15 * 60_000,
    lockoutMaxMs: 60 * 60_000,
  },
  /**
   * Legacy Mail2Go passwords, self-registration links and staff access requests. Kept on by default so no
   * existing user is locked out; switch off (UNIMAIL_LEGACY_PASSWORD_LOGIN=false) once users sign in by
   * code, passkey or Google. Password hashes are never deleted.
   */
  legacyPasswordLogin: process.env.UNIMAIL_LEGACY_PASSWORD_LOGIN !== "false",
  /** Public URL of the web app (SSO returns the browser here). */
  webUrl: (process.env.UNIMAIL_WEB_URL ?? "http://localhost:3000").replace(/\/$/, ""),
};

export const googleEnabled = () =>
  (config.google.enabled || (config.demoMode && config.google.demoEnabled)) &&
  !!(config.google.clientId && config.google.clientSecret && config.google.redirectUri && config.google.issuer) &&
  // Without an approved Workspace domain nobody could be recognised, so the button is not offered.
  (config.demoMode || !!(config.google.studentDomain || config.google.staffDomain));

export const demoGoogleEmailKind = (email: string): "student" | "staff" | null => {
  const normalized = email.trim().toLowerCase();
  if (config.google.demoStudentEmails.has(normalized)) return "student";
  if (config.google.demoStaffEmails.has(normalized)) return "staff";
  return null;
};

export const exactPilotEmailAllowed = (allowed: ReadonlySet<string>, email: string) => {
  const normalized = email.trim().toLowerCase();
  return allowed.size > 0 && allowed.has(normalized);
};

/** The trial list restricts sign-up only while it has entries. */
export const enrolmentLimited = () => config.id.pilotAllowedEmails.size > 0;
export const enrolmentAllowed = (email: string) => !enrolmentLimited() || exactPilotEmailAllowed(config.id.pilotAllowedEmails, email);
