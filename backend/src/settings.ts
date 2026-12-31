import { MEMBER_TERMS, ORGANIZATION_TYPES, organizationErrors } from "../../frontend/src/lib/organization";

/**
 * Every environment variable this software reads. It drives the check at start-up, the warning about
 * misspelt names and docs/ENVIRONMENT.md (`npm run docs:env`). A test fails when code reads a variable
 * that is not listed here.
 */
type Kind = "text" | "secret" | "boolean" | "number" | "url" | "pattern" | "json" | readonly string[];
type Group = "Basics" | "Organisation" | "Who may sign in" | "Email" | "Sign-in codes" | "Passwords and sessions" | "Passkeys" | "Google sign-in" | "Single sign-on (OpenID Connect)" | "Collection" | "Database" | "Backups (SQLite)" | "Operations" | "Demonstration and development";
export interface Setting { name: string; group: Group; kind: Kind; about: string; default?: string }

const s = (group: Group, name: string, kind: Kind, about: string, fallback?: string): Setting => ({ group, name, kind, about, default: fallback });

export const SETTINGS: readonly Setting[] = [
  s("Basics", "NODE_ENV", ["production", "development", "test"], "`production` turns on the secure defaults and the start-up check. The Docker images set it.", "development"),
  s("Basics", "UNIMAIL_WEB_URL", "url", "The address people type to open the site. Used in emailed links, so it is required in production.", "http://localhost:3000"),
  s("Basics", "UNIMAIL_RUNTIME_PROVIDER", ["postgres", "sqlite"], "Database. PostgreSQL is recommended; SQLite is for trying the software out (see docs/SQLITE.md).", "sqlite (the Docker setup uses postgres)"),
  s("Basics", "API_HOST", "text", "Network address the API listens on. Keep it private: only the web app should reach it.", "127.0.0.1"),
  s("Basics", "API_PORT", "number", "Port the API listens on.", "4000"),
  s("Basics", "API_PROXY_TARGET", "url", "Where the web app finds the API. Read when the web app is built.", "http://127.0.0.1:4000"),
  s("Basics", "UNIMAIL_WEB_ORIGINS", "text", "SQLite only: comma-separated origins allowed to call the API directly. Not needed for normal use.", "local addresses"),
  s("Basics", "UNIMAIL_COOKIE_SECURE", "boolean", "Send session cookies over HTTPS only. Set `false` only for a private test network without HTTPS.", "true in production, except on http://localhost"),
  s("Basics", "UNIMAIL_TRUST_PROXY", "text", "Proxies whose X-Forwarded-For header is believed (Express `trust proxy` syntax).", "loopback, linklocal, uniquelocal"),

  s("Organisation", "UNIMAIL_APP_NAME", "text", "Product name shown in the header, page titles and emails.", "Mail2Go"),
  s("Organisation", "UNIMAIL_ORG_NAME", "text", "Your organisation, for example Riverside Apartments."),
  s("Organisation", "UNIMAIL_ORG_ADDRESS", "text", "Address shown on the home page."),
  s("Organisation", "UNIMAIL_ORG_TYPE", ORGANIZATION_TYPES, "Chooses the words used for places and people.", "university"),
  s("Organisation", "UNIMAIL_MEMBER_TERM", MEMBER_TERMS, "Overrides the word for the people who receive parcels.", "depends on the organisation type"),
  s("Organisation", "UNIMAIL_LOGO_URL", "text", "Path of a logo served by this site, for example `/branding/logo.svg`."),
  s("Organisation", "UNIMAIL_BRAND_COLOR", "text", "Main colour, as #RRGGBB. Darkened automatically if white text on it would be hard to read.", "#0756B5"),
  s("Organisation", "UNIMAIL_ACCENT_COLOR", "text", "Accent colour, as #RRGGBB.", "#FFD400"),
  s("Organisation", "UNIMAIL_DEFAULT_LANGUAGE", ["en", "ms"], "First-visit language: English or Malay. Visitors can switch.", "en"),
  s("Organisation", "UNIMAIL_TIME_ZONE", "text", "IANA time zone for dates in emails and opening hours, for example Europe/London.", "UTC"),
  s("Organisation", "UNIMAIL_SUPPORT_EMAIL", "text", "Contact address shown to people who need help."),
  s("Organisation", "UNIMAIL_EMAIL_EXAMPLE", "text", "Example address shown in the sign-in field.", "name@example.org"),

  s("Who may sign in", "UNIMAIL_REGISTRATION_UNIVERSITY_ID", "text", "Id of the organisation record new people belong to. The set-up command creates `org` unless told otherwise."),
  s("Who may sign in", "UNIMAIL_MEMBER_EMAIL_DOMAINS", "text", "Comma-separated email domains of the people who receive parcels. Empty: only the eligibility list decides."),
  s("Who may sign in", "UNIMAIL_STAFF_EMAIL_DOMAINS", "text", "Comma-separated email domains of staff."),
  s("Who may sign in", "UNIMAIL_STUDENT_EMAIL_PATTERN", "pattern", "Exact rule for member addresses, as a regular expression whose first group is the member number. Replaces the domain list."),
  s("Who may sign in", "UNIMAIL_STAFF_EMAIL_PATTERN", "pattern", "Exact rule for staff addresses."),
  s("Who may sign in", "UNIMAIL_STUDENT_MAILBOX_REGISTRATION", "boolean", "Let people with a matching address register themselves by confirming it.", "false"),
  s("Who may sign in", "UNIMAIL_STUDENT_SSO_REGISTRATION", "boolean", "Create accounts at the first single sign-on.", "false"),
  s("Who may sign in", "UNIMAIL_ID_PILOT_ALLOWED_EMAILS", "text", "Optional trial run: only these exact addresses can enrol. Empty means no such limit."),

  s("Email", "UNIMAIL_MAIL_TRANSPORT", ["smtp", "resend", "webhook", "log", "disabled"], "How email is sent. `log` sends nothing.", "chosen from the settings below"),
  s("Email", "UNIMAIL_MAIL_FROM", "text", "Sender, for example `Parcel Office <parcels@example.org>`."),
  s("Email", "UNIMAIL_SMTP_HOST", "text", "Your mail server."),
  s("Email", "UNIMAIL_SMTP_PORT", "number", "Mail server port.", "587"),
  s("Email", "UNIMAIL_SMTP_SECURE", "boolean", "Use TLS from the first byte (usually port 465).", "false"),
  s("Email", "UNIMAIL_SMTP_ALLOW_PLAINTEXT", "boolean", "Allow sending without encryption. Only for a mail server on the same private network.", "false"),
  s("Email", "UNIMAIL_SMTP_USER", "text", "Mail server user name."),
  s("Email", "UNIMAIL_SMTP_PASSWORD", "secret", "Mail server password."),
  s("Email", "UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS", "boolean", "Allow email to any registered person. In production nobody receives email until this is `true` or the list below is filled in.", "false"),
  s("Email", "UNIMAIL_MAIL_RECIPIENT_ALLOWLIST", "text", "Comma-separated addresses or `@domain` entries that may receive email."),
  s("Email", "UNIMAIL_PARCEL_EMAIL_EVENTS", "text", "Which events send email: received, ready, hold, released, collected, reminder. Present but empty: none.", "all"),
  s("Email", "UNIMAIL_MAIL_INTERVAL_MS", "number", "How often the outbox is checked.", "5000"),
  s("Email", "UNIMAIL_MAIL_WEBHOOK_URL", "url", "Send email through your own relay instead of SMTP."),
  s("Email", "RESEND_API_KEY", "secret", "Optional: send through the Resend service instead of SMTP."),
  s("Email", "UNIMAIL_RESEND_URL", "url", "Address of the Resend API.", "https://api.resend.com/emails"),

  s("Sign-in codes", "UNIMAIL_OTP_ENABLED", "boolean", "Sign in with a six-digit code sent by email, for people on the eligibility list. Needs working email.", "false"),
  s("Sign-in codes", "UNIMAIL_OTP_SECRET", "secret", "Protects the codes. At least 32 random characters."),
  s("Sign-in codes", "UNIMAIL_OTP_STUDENT_EMAIL_PATTERN", "pattern", "Member address rule for codes only.", "UNIMAIL_STUDENT_EMAIL_PATTERN"),
  s("Sign-in codes", "UNIMAIL_OTP_STAFF_EMAIL_PATTERN", "pattern", "Staff address rule for codes only.", "UNIMAIL_STAFF_EMAIL_PATTERN"),
  s("Sign-in codes", "UNIMAIL_OTP_RESEND_SECONDS", "number", "Wait before another code can be requested.", "60"),
  s("Sign-in codes", "UNIMAIL_OTP_PER_IDENTITY_15M", "number", "Codes per person in 15 minutes.", "3"),
  s("Sign-in codes", "UNIMAIL_OTP_PER_IDENTITY_24H", "number", "Codes per person in 24 hours.", "5"),
  s("Sign-in codes", "UNIMAIL_OTP_PER_IP_15M", "number", "Codes per network address in 15 minutes. Generous, because a whole building can share one.", "150"),
  s("Sign-in codes", "UNIMAIL_OTP_DAILY_EMAIL_BUDGET", "number", "Most codes sent per day.", "1000"),
  s("Sign-in codes", "UNIMAIL_OTP_BUDGET_ALERT_RATIO", "number", "Share of the daily limit that triggers a warning.", "0.8"),

  s("Passwords and sessions", "UNIMAIL_LEGACY_PASSWORD_LOGIN", "boolean", "Allow email and password sign-in, activation links and password reset. Set `false` once everyone uses codes, passkeys or single sign-on.", "true"),
  s("Passwords and sessions", "UNIMAIL_SESSION_TTL_MINUTES", "number", "How long a sign-in lasts.", "480"),
  s("Passwords and sessions", "UNIMAIL_ACTIVATION_TTL_MINUTES", "number", "How long an activation link works.", "1440"),
  s("Passwords and sessions", "UNIMAIL_RATE_LIMITS", "json", "Overrides for the request limits, as JSON."),

  s("Passkeys", "UNIMAIL_ID_ENABLED", "boolean", "Sign in with a fingerprint, face or security key.", "false"),
  s("Passkeys", "UNIMAIL_ID_RP_ID", "text", "Domain the passkeys belong to. It cannot change later without everyone enrolling again.", "host of UNIMAIL_WEB_URL"),
  s("Passkeys", "UNIMAIL_ID_RP_NAME", "text", "Name shown by the device.", "the product name and ID"),
  s("Passkeys", "UNIMAIL_ID_ORIGINS", "text", "Comma-separated site addresses that may use the passkeys.", "UNIMAIL_WEB_URL"),
  s("Passkeys", "UNIMAIL_ID_STUDENT_IDLE_MINUTES", "number", "Members are signed out after this long without activity.", "1440"),
  s("Passkeys", "UNIMAIL_ID_STAFF_IDLE_MINUTES", "number", "Staff are signed out after this long without activity.", "60"),
  s("Passkeys", "UNIMAIL_ID_REAUTH_MINUTES", "number", "Sensitive actions need a passkey check this recent.", "10"),

  s("Google sign-in", "UNIMAIL_GOOGLE_ENABLED", "boolean", "Offer Google Workspace sign-in. Personal Gmail accounts are refused.", "false"),
  s("Google sign-in", "UNIMAIL_GOOGLE_CLIENT_ID", "text", "From the Google Cloud console."),
  s("Google sign-in", "UNIMAIL_GOOGLE_CLIENT_SECRET", "secret", "From the Google Cloud console."),
  s("Google sign-in", "UNIMAIL_GOOGLE_REDIRECT_URI", "url", "`<UNIMAIL_WEB_URL>/api/auth/google/callback`"),
  s("Google sign-in", "UNIMAIL_GOOGLE_STUDENT_DOMAIN", "text", "Workspace domain of members.", "first member domain"),
  s("Google sign-in", "UNIMAIL_GOOGLE_STAFF_DOMAIN", "text", "Workspace domain of staff.", "first staff domain"),
  s("Google sign-in", "UNIMAIL_GOOGLE_STUDENT_EMAIL_PATTERN", "pattern", "Member address rule for Google only.", "UNIMAIL_STUDENT_EMAIL_PATTERN"),
  s("Google sign-in", "UNIMAIL_GOOGLE_ISSUER", "url", "Identity issuer.", "https://accounts.google.com"),
  s("Google sign-in", "UNIMAIL_GOOGLE_LABEL", "text", "Button text.", "Google"),
  s("Google sign-in", "UNIMAIL_GOOGLE_SCOPE", "text", "Requested scopes.", "openid email profile"),

  s("Single sign-on (OpenID Connect)", "UNIMAIL_OIDC_ENABLED", "boolean", "Offer single sign-on with Keycloak, Authentik, Entra ID, Okta or any OpenID Connect provider.", "false"),
  s("Single sign-on (OpenID Connect)", "UNIMAIL_OIDC_ISSUER", "url", "Issuer address."),
  s("Single sign-on (OpenID Connect)", "UNIMAIL_OIDC_CLIENT_ID", "text", "Client id."),
  s("Single sign-on (OpenID Connect)", "UNIMAIL_OIDC_CLIENT_SECRET", "secret", "Client secret."),
  s("Single sign-on (OpenID Connect)", "UNIMAIL_OIDC_REDIRECT_URI", "url", "`<UNIMAIL_WEB_URL>/api/auth/sso/callback`"),
  s("Single sign-on (OpenID Connect)", "UNIMAIL_OIDC_LABEL", "text", "Name of the account people sign in with.", "university account"),
  s("Single sign-on (OpenID Connect)", "UNIMAIL_OIDC_SCOPE", "text", "Requested scopes.", "openid email profile"),
  s("Single sign-on (OpenID Connect)", "UNIMAIL_OIDC_TENANT_ID", "text", "Microsoft Entra directory id. Required for Entra, so that other directories cannot sign in."),
  s("Single sign-on (OpenID Connect)", "UNIMAIL_OIDC_MAX_AUTH_AGE_SECONDS", "number", "Require a provider sign-in this recent."),

  s("Collection", "UNIMAIL_COURIERS", "text", "Comma-separated couriers offered when registering a parcel, from the built-in list. `Other` is always offered.", "all"),
  s("Collection", "UNIMAIL_QR_TTL_MINUTES", "number", "How long a pickup QR code works. The page renews it by itself.", "60 on PostgreSQL, 1440 on SQLite"),
  s("Collection", "UNIMAIL_PROXY_CODE_KEY", "secret", "Encrypts approval codes for collection by another person: 32 random bytes in base64 (`openssl rand -base64 32`). Required with PostgreSQL."),
  s("Collection", "UNIMAIL_REMINDERS_ENABLED", "boolean", "PostgreSQL: email reminders for waiting parcels.", "false"),
  s("Collection", "UNIMAIL_REMINDER_HOURS", "text", "Hours after a parcel is ready at which reminders go out, for example `48,120`."),
  s("Collection", "UNIMAIL_UNCLAIMED_SWEEP_MS", "number", "SQLite: how often unclaimed parcels are checked. 0 turns it off.", "900000"),

  s("Database", "POSTGRES_RUNTIME_URL", "secret", "Connection used by the API and the worker. Use a role that cannot change the schema."),
  s("Database", "POSTGRES_MIGRATION_URL", "secret", "Connection that owns the schema. Only the migration command uses it."),
  s("Database", "MIGRATIONS_DIR", "text", "Folder with the database migrations.", "backend/prisma/migrations-postgres"),
  s("Database", "UNIMAIL_POSTGRES_TRANSACTION_TIMEOUT_MS", "number", "Longest time one operation may take.", "30000"),
  s("Database", "UNIMAIL_POSTGRES_WORKER_INTERVAL_MS", "number", "How often the worker checks for email to send.", "UNIMAIL_MAIL_INTERVAL_MS"),
  s("Database", "UNIMAIL_REMINDER_SCAN_MS", "number", "How often the worker looks for due reminders.", "60000"),
  s("Database", "UNIMAIL_DB", "text", "SQLite database file.", "./data/unimail.sqlite"),

  s("Operations", "UNIMAIL_RETENTION_DELETION", ["off", "manual", "automatic"], "Permanent deletion of old records and of one person's data. `manual`: an administrator confirms each time. `automatic`: the worker also deletes hourly what is past its approved period. See docs/DATA_RETENTION.md.", "off"),
  s("Backups (SQLite)", "UNIMAIL_BACKUP_DIR", "text", "Where backups are written.", "./data/backups"),
  s("Backups (SQLite)", "UNIMAIL_BACKUP_KEEP", "number", "How many backups are kept.", "14"),
  s("Backups (SQLite)", "UNIMAIL_BACKUP_KEY", "secret", "Encrypts backups. Required in production."),
  s("Backups (SQLite)", "UNIMAIL_BACKUP_REQUIRE_ENCRYPTION", "boolean", "Refuse to write an unencrypted backup.", "true in production"),

  s("Operations", "UNIMAIL_DATA_CLASSIFICATION", ["synthetic", "operational"], "Set `operational` when the installation holds real records; it removes the demonstration-data notice.", "synthetic"),
  s("Operations", "UNIMAIL_ALERT_TRANSPORT", ["log", "memory", "disabled"], "Where operational alerts go.", "log"),
  s("Operations", "UNIMAIL_ALERT_INTERVAL_MS", "number", "How often alerts are evaluated. 0 turns them off.", "60000"),
  s("Operations", "UNIMAIL_WORKER_MARKER", "text", "File the worker writes its release id to when it starts, for deployment scripts."),

  s("Demonstration and development", "UNIMAIL_ALLOW_DEMO_DATA", "boolean", "Allow an empty SQLite database to be filled with made-up people and parcels in production mode.", "false"),
  s("Demonstration and development", "UNIMAIL_SEED_PASSWORD", "secret", "Password of the made-up SQLite accounts. Required in production mode, at least 12 characters."),
  s("Demonstration and development", "UNIMAIL_SEED_DEMO_GRANTS", "boolean", "Give the made-up administrator accounts their permissions. Never applies in production mode.", "true"),
  s("Demonstration and development", "UNIMAIL_DEMO_DEPLOYMENT", "boolean", "Show the /demo pages, which run on made-up data in the browser.", "false"),
  s("Demonstration and development", "UNIMAIL_DEMO_MODE", "boolean", "PostgreSQL demonstration. Refused unless the database name ends in `_demo`.", "false"),
  s("Demonstration and development", "UNIMAIL_DEMO_GOOGLE_ENABLED", "boolean", "Demonstration only: accept the listed personal Google accounts.", "false"),
  s("Demonstration and development", "UNIMAIL_DEMO_GOOGLE_STUDENT_EMAILS", "text", "Demonstration only: exact member addresses."),
  s("Demonstration and development", "UNIMAIL_DEMO_GOOGLE_STAFF_EMAILS", "text", "Demonstration only: exact staff addresses."),
  s("Demonstration and development", "UNIMAIL_POSTGRES_ALLOW_LOCAL", "boolean", "Tests only: lets the test scripts use a local database.", "false"),
  s("Demonstration and development", "POSTGRES_STAGING_URL", "secret", "Tests only: database for the read-only comparison API."),
  s("Demonstration and development", "POSTGRES_STAGING_PORT", "number", "Tests only: its port."),
  s("Demonstration and development", "UNIMAIL_ALLOWED_DEV_ORIGIN", "text", "Development server only: extra host names allowed to load it."),
  s("Demonstration and development", "NEXT_OUTPUT", ["standalone"], "Set while building the Docker image: collects only the files the server needs."),
  s("Demonstration and development", "NEXT_DIST_DIR", "text", "Build folder of the web app.", ".next"),
  s("Demonstration and development", "NEXT_PUBLIC_UNIMAIL_API_URL", "text", "Development only: API address the browser uses.", "/api"),
];

/** Names from earlier releases that no longer do anything; accepted so old files keep working. */
export const RETIRED = new Set(["UNIMAIL_POSTGRES_STAGING", "UNIMAIL_FIXTURE_MIGRATIONS"]);

const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);
export const isLoopback = (host: string) => LOOPBACK.has(host.toLowerCase());
export const DEFAULT_SEED_PASSWORD = "UniMail-Test-2026!";
export const DEFAULT_OTP_SECRET = "mail2go-development-otp-secret-not-for-production";

// `NAME=` in an env file means "not set": use the default instead of an empty value.
// (An empty UNIMAIL_PARCEL_EMAIL_EVENTS is a choice: send no parcel email.)
for (const name of Object.keys(process.env)) if (name.startsWith("UNIMAIL_") && name !== "UNIMAIL_PARCEL_EMAIL_EVENTS" && !process.env[name]?.trim()) delete process.env[name];

type Env = Readonly<Record<string, string | undefined>>;
const parseUrl = (value: string | undefined) => { try { return value ? new URL(value) : undefined; } catch { return undefined; } };

/** Whether session cookies are limited to HTTPS when UNIMAIL_COOKIE_SECURE is not set. */
export function secureCookiesByDefault(env: Env): boolean {
  if (env.NODE_ENV !== "production") return false;
  const web = parseUrl(env.UNIMAIL_WEB_URL?.trim());
  return !(web?.protocol === "http:" && isLoopback(web.hostname));
}

function checkValue(setting: Setting, value: string): string | undefined {
  const { name, kind } = setting;
  if (kind === "boolean" && value !== "true" && value !== "false") return `${name} must be true or false`;
  if (kind === "number" && !(Number.isFinite(Number(value)) && Number(value) >= 0)) return `${name} must be a number`;
  if (kind === "url" && !["http:", "https:"].includes(parseUrl(value)?.protocol ?? "")) return `${name} must be a full http(s) address`;
  if (kind === "pattern") { try { new RegExp(value, "i"); } catch { return `${name} is not a valid regular expression`; } }
  if (kind === "json") { try { JSON.parse(value); } catch { return `${name} is not valid JSON`; } }
  if (Array.isArray(kind) && !kind.includes(value)) return `${name} must be one of: ${kind.join(", ")}`;
  return undefined;
}

/** Microsoft Entra needs a pinned tenant. The host is compared, not searched for in the address. */
export function isMicrosoftIssuer(issuer: string | undefined): boolean {
  try { return new URL(issuer ?? "").hostname === "login.microsoftonline.com"; } catch { return false; }
}

/** Checks the whole environment. Messages name variables, never their values. */
export function checkSettings(env: Env): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  const known = new Map(SETTINGS.map((x) => [x.name, x]));
  const on = (name: string) => env[name] === "true";
  const has = (name: string) => !!env[name]?.trim();

  for (const setting of SETTINGS) {
    const value = env[setting.name]?.trim();
    const problem = value ? checkValue(setting, value) : undefined;
    if (problem) errors.push(problem);
  }
  for (const problem of organizationErrors(env)) if (!errors.some((e) => e.split(" ")[0] === problem.split(" ")[0])) errors.push(problem);
  for (const name of Object.keys(env)) {
    if (!name.startsWith("UNIMAIL_") || known.has(name)) continue;
    warnings.push(RETIRED.has(name) ? `${name} no longer does anything; remove it` : `${name} is not a setting of this software; check the spelling`);
  }

  const production = env.NODE_ENV === "production";
  const postgres = env.UNIMAIL_RUNTIME_PROVIDER === "postgres";
  const web = parseUrl(env.UNIMAIL_WEB_URL?.trim());

  if (production) {
    if (!has("UNIMAIL_WEB_URL")) errors.push("UNIMAIL_WEB_URL is required: emailed links and sign-in depend on it");
    else if (web?.protocol === "http:" && !isLoopback(web.hostname) && env.UNIMAIL_COOKIE_SECURE !== "false") {
      errors.push("UNIMAIL_WEB_URL uses http: put the site behind HTTPS, or set UNIMAIL_COOKIE_SECURE=false for a private test network");
    }
    if (web?.protocol === "https:" && env.UNIMAIL_COOKIE_SECURE === "false") errors.push("UNIMAIL_COOKIE_SECURE=false would send session cookies unprotected; remove it");
    if (web?.protocol === "http:" && !isLoopback(web.hostname)) warnings.push("The site is served without HTTPS: passwords and parcels can be read on the network, and phone cameras will not scan");
    if (env.UNIMAIL_DATA_CLASSIFICATION !== "operational") warnings.push("UNIMAIL_DATA_CLASSIFICATION is not operational: pages say the records are demonstration data");
  }

  if (postgres) {
    if (!has("POSTGRES_RUNTIME_URL")) errors.push("POSTGRES_RUNTIME_URL is required with UNIMAIL_RUNTIME_PROVIDER=postgres");
    if (has("UNIMAIL_PROXY_CODE_KEY")) {
      if (Buffer.from(env.UNIMAIL_PROXY_CODE_KEY!, "base64").length !== 32) errors.push("UNIMAIL_PROXY_CODE_KEY must be 32 bytes in base64 (openssl rand -base64 32)");
    } else if (production) errors.push("UNIMAIL_PROXY_CODE_KEY is required: collection by another person uses it (openssl rand -base64 32)");
  }

  // Demonstration switches must never open a real installation.
  if (on("UNIMAIL_DEMO_MODE")) {
    const database = decodeURIComponent(parseUrl(env.POSTGRES_RUNTIME_URL)?.pathname.slice(1) ?? "");
    if (!postgres) errors.push("UNIMAIL_DEMO_MODE works with PostgreSQL only");
    else if (!database.endsWith("_demo")) errors.push("UNIMAIL_DEMO_MODE is refused: the database name must end in _demo");
    if (!isLoopback(env.API_HOST ?? "127.0.0.1")) errors.push("UNIMAIL_DEMO_MODE is refused: API_HOST must be a loopback address");
    if (env.UNIMAIL_DATA_CLASSIFICATION === "operational") errors.push("UNIMAIL_DEMO_MODE is refused on an installation marked operational");
  } else {
    for (const name of ["UNIMAIL_DEMO_GOOGLE_ENABLED"]) if (on(name)) errors.push(`${name} works only with UNIMAIL_DEMO_MODE=true`);
  }
  if (production && on("UNIMAIL_DEMO_DEPLOYMENT")) warnings.push("UNIMAIL_DEMO_DEPLOYMENT=true shows the demonstration pages");
  if (on("UNIMAIL_ALLOW_DEMO_DATA") && env.UNIMAIL_DATA_CLASSIFICATION === "operational") errors.push("UNIMAIL_ALLOW_DEMO_DATA is refused on an installation marked operational");
  if (production && !postgres) warnings.push("SQLite is meant for trying the software out; use PostgreSQL for a real installation (docs/SQLITE.md)");

  // Email
  const transport = env.UNIMAIL_MAIL_TRANSPORT || (has("UNIMAIL_SMTP_HOST") ? "smtp" : has("RESEND_API_KEY") ? "resend" : has("UNIMAIL_MAIL_WEBHOOK_URL") ? "webhook" : "log");
  const needs: Record<string, string> = { smtp: "UNIMAIL_SMTP_HOST", resend: "RESEND_API_KEY", webhook: "UNIMAIL_MAIL_WEBHOOK_URL" };
  const delivers = transport in needs;
  if (delivers && !has(needs[transport])) errors.push(`UNIMAIL_MAIL_TRANSPORT=${transport} needs ${needs[transport]}`);
  if (production && delivers && !/@/.test(env.UNIMAIL_MAIL_FROM ?? "")) errors.push("UNIMAIL_MAIL_FROM is required to send email");
  if (production && delivers && !on("UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS") && !has("UNIMAIL_MAIL_RECIPIENT_ALLOWLIST")) warnings.push("Nobody will receive email: set UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS=true or fill in UNIMAIL_MAIL_RECIPIENT_ALLOWLIST");
  if (production && !delivers) warnings.push("No email is sent: set UNIMAIL_SMTP_HOST for notifications and password reset");

  // Sign-in
  if (on("UNIMAIL_OTP_ENABLED")) {
    const secret = env.UNIMAIL_OTP_SECRET?.trim() ?? "";
    if (production && (secret.length < 32 || secret === DEFAULT_OTP_SECRET)) errors.push("UNIMAIL_OTP_SECRET must be at least 32 random characters (openssl rand -hex 32)");
    if (production && !has("UNIMAIL_REGISTRATION_UNIVERSITY_ID")) errors.push("UNIMAIL_OTP_ENABLED needs UNIMAIL_REGISTRATION_UNIVERSITY_ID");
    if (production && !delivers) errors.push("UNIMAIL_OTP_ENABLED needs working email");
  }
  for (const provider of ["GOOGLE", "OIDC"]) {
    if (!on(`UNIMAIL_${provider}_ENABLED`)) continue;
    for (const part of ["CLIENT_ID", "CLIENT_SECRET", "REDIRECT_URI", ...(provider === "OIDC" ? ["ISSUER"] : [])]) if (!has(`UNIMAIL_${provider}_${part}`)) errors.push(`UNIMAIL_${provider}_ENABLED needs UNIMAIL_${provider}_${part}`);
  }
  if (on("UNIMAIL_OIDC_ENABLED") && isMicrosoftIssuer(env.UNIMAIL_OIDC_ISSUER) && !has("UNIMAIL_OIDC_TENANT_ID")) errors.push("UNIMAIL_OIDC_TENANT_ID is required for Microsoft Entra: without it any directory could sign in");
  if (env.UNIMAIL_LEGACY_PASSWORD_LOGIN === "false" && !["UNIMAIL_OTP_ENABLED", "UNIMAIL_ID_ENABLED", "UNIMAIL_GOOGLE_ENABLED", "UNIMAIL_OIDC_ENABLED"].some(on)) errors.push("Nobody could sign in: UNIMAIL_LEGACY_PASSWORD_LOGIN is false and no other sign-in method is on");
  if (has("UNIMAIL_ID_RP_ID") && web && web.hostname !== env.UNIMAIL_ID_RP_ID && !web.hostname.endsWith(`.${env.UNIMAIL_ID_RP_ID}`)) errors.push("UNIMAIL_ID_RP_ID must be the host of UNIMAIL_WEB_URL or a parent domain of it");
  return { errors, warnings };
}

/** Runs before anything opens. Production stops on an error; development only prints it, except for demo switches. */
export function assertSettings(env: Env = process.env) {
  const { errors, warnings } = checkSettings(env);
  for (const message of warnings) console.warn(JSON.stringify({ level: "warn", msg: "settings", detail: message }));
  const fatal = env.NODE_ENV === "production" ? errors : errors.filter((e) => e.includes("DEMO_"));
  for (const message of errors.filter((e) => !fatal.includes(e))) console.warn(JSON.stringify({ level: "warn", msg: "settings", detail: message }));
  if (fatal.length) throw new Error(`The settings need attention before the server can start:\n${fatal.map((e) => `  - ${e}`).join("\n")}\nSee docs/ENVIRONMENT.md.`);
}

/**
 * The SQLite runtime always starts from made-up people and parcels. In production mode that has to be asked
 * for, with a password of its own; elsewhere the well-known password is refused once other machines can connect.
 */
export function demoSeedProblem(env: Env): string | undefined {
  const password = env.UNIMAIL_SEED_PASSWORD || "";
  const known = !password || password === DEFAULT_SEED_PASSWORD;
  if (env.NODE_ENV === "production") {
    if (!on(env, "UNIMAIL_ALLOW_DEMO_DATA")) return "This SQLite database is empty and would be filled with demonstration accounts. Use PostgreSQL for a real installation, or set UNIMAIL_ALLOW_DEMO_DATA=true to try the software out.";
    if (known || password.length < 12) return "UNIMAIL_SEED_PASSWORD must be set to a password of your own, at least 12 characters.";
  } else if (known && !isLoopback(env.API_HOST ?? "127.0.0.1")) return "The demonstration accounts have a well-known password. Set UNIMAIL_SEED_PASSWORD, or keep API_HOST on 127.0.0.1.";
  return undefined;
}
const on = (env: Env, name: string) => env[name] === "true";

/** docs/ENVIRONMENT.md */
export function environmentReference(): string {
  const groups = [...new Set(SETTINGS.map((x) => x.group))];
  const kind = (k: Kind) => (typeof k === "string" ? { text: "text", secret: "secret", boolean: "`true` / `false`", number: "number", url: "web address", pattern: "regular expression", json: "JSON" }[k] : k.map((v) => `\`${v}\``).join(", "));
  const cell = (v: string) => v.replace(/[\\|]/g, "\\$&");
  return [
    "# Environment variables", "",
    "<!-- Generated from backend/src/settings.ts by `npm run docs:env`. Do not edit by hand. -->", "",
    "Copy `.env.example` to `.env` and change what you need; everything else has a default. The API checks these settings when it starts. In production it refuses to start on an error and says which setting to fix. Values are never printed.", "",
    "Some names say `STUDENT` or `UNIVERSITY` for historical reasons. They apply to every kind of organisation.", "",
    ...groups.flatMap((group) => [`## ${group}`, "", "| Variable | Value | Default | What it does |", "| --- | --- | --- | --- |",
      ...SETTINGS.filter((x) => x.group === group).map((x) => `| \`${x.name}\` | ${cell(kind(x.kind))} | ${x.default ? cell(x.default) : "—"} | ${cell(x.about)} |`), ""]),
  ].join("\n");
}

if (require.main === module) {
  if (process.argv.includes("--check")) {
    const { errors, warnings } = checkSettings(process.env);
    for (const e of errors) console.log(`ERROR  ${e}`);
    for (const w of warnings) console.log(`WARN   ${w}`);
    console.log(errors.length ? `${errors.length} error(s)` : "Settings are valid.");
    process.exitCode = errors.length ? 1 : 0;
  } else process.stdout.write(environmentReference());
}
