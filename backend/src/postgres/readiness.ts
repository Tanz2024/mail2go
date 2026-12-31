import { readdirSync } from "node:fs";
import { join } from "node:path";
import { checkSettings } from "../settings";
import { createPostgresConnection } from "./connection";

/**
 * Production readiness check for the PostgreSQL runtime. Run on the server with the service
 * environment loaded, before (re)starting the services:
 *
 *   sudo -u mail2go sh -c 'set -a; . /etc/mail2go/mail2go.env; set +a; \
 *     node backend/dist/backend/src/postgres/readiness.js [path/to/migrations-postgres]'
 *
 * FAIL = unsafe or broken; WARN = allowed, but confirm it is intended. Exit code 1 on any FAIL.
 */

type Level = "PASS" | "WARN" | "FAIL";
export interface Finding { level: Level; check: string; detail: string }

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const TABLES = ["users", "parcels", "pickup_credentials", "audit_events", "legacy_auth_accounts", "legacy_auth_sessions", "email_outbox", "notifications", "rate_limit_counters", "oidc_pending_logins", "email_verifications", "staff_access_requests", "parcel_reminders", "webauthn_credentials", "webauthn_challenges", "account_recovery_requests", "eligible_identities", "eligibility_imports", "otp_challenges", "otp_request_events", "otp_lockouts"];

/** Pure configuration checks (unit-tested). */
export function checkEnvironment(env: Record<string, string | undefined>): Finding[] {
  const out: Finding[] = [];
  const add = (level: Level, check: string, detail: string) => out.push({ level, check, detail });
  const on = (k: string) => env[k] === "true";

  for (const problem of checkSettings(env).errors) add("FAIL", "Settings", problem);
  add(env.NODE_ENV === "production" ? "PASS" : "FAIL", "NODE_ENV", `NODE_ENV=${env.NODE_ENV ?? "(unset)"}; production enables secure defaults`);
  add(LOOPBACK.has(env.API_HOST ?? "127.0.0.1") ? "PASS" : "WARN", "API_HOST", `API listens on ${env.API_HOST ?? "127.0.0.1"}; only the web app or reverse proxy should reach it`);
  add(env.UNIMAIL_COOKIE_SECURE !== "false" ? "PASS" : "FAIL", "Secure cookies", env.UNIMAIL_COOKIE_SECURE === "false" ? "UNIMAIL_COOKIE_SECURE=false sends session cookies over HTTP" : "session cookies are Secure");
  add(env.UNIMAIL_TRUST_PROXY ? "PASS" : "WARN", "Proxy trust", env.UNIMAIL_TRUST_PROXY ? `trust proxy = ${env.UNIMAIL_TRUST_PROXY}` : "UNIMAIL_TRUST_PROXY unset (default trusts private ranges)");
  const web = env.UNIMAIL_WEB_URL ?? "";
  add(web.startsWith("https://") ? "PASS" : "FAIL", "UNIMAIL_WEB_URL", web ? `emailed links use ${web}` : "unset: emailed links would point at localhost");
  add(env.UNIMAIL_SEED_DEMO_GRANTS === "false" || env.NODE_ENV === "production" ? "PASS" : "FAIL", "Demo grants", "synthetic demo permission grants are not seeded");

  // Mail: the worker must have a real transport and a recipient policy.
  const transport = env.UNIMAIL_MAIL_TRANSPORT || (env.UNIMAIL_SMTP_HOST ? "smtp" : env.RESEND_API_KEY ? "resend" : env.UNIMAIL_MAIL_WEBHOOK_URL ? "webhook" : "log");
  const real = ["smtp", "resend", "webhook"].includes(transport);
  const allow = (env.UNIMAIL_MAIL_RECIPIENT_ALLOWLIST ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  if (transport === "resend") add(env.RESEND_API_KEY ? "PASS" : "FAIL", "Resend key", env.RESEND_API_KEY ? "RESEND_API_KEY set" : "UNIMAIL_MAIL_TRANSPORT=resend without RESEND_API_KEY");
  if (transport === "smtp") add(env.UNIMAIL_SMTP_HOST ? "PASS" : "FAIL", "Mail server", env.UNIMAIL_SMTP_HOST ? "UNIMAIL_SMTP_HOST set" : "UNIMAIL_MAIL_TRANSPORT=smtp without UNIMAIL_SMTP_HOST");
  if (real) {
    add(/@/.test(env.UNIMAIL_MAIL_FROM ?? "") && !/\.example(?![.\w])|@example\./.test(env.UNIMAIL_MAIL_FROM ?? "") ? "PASS" : "FAIL", "Sender", `UNIMAIL_MAIL_FROM=${env.UNIMAIL_MAIL_FROM ?? "(unset)"}`);
  } else add("WARN", "Mail transport", `UNIMAIL_MAIL_TRANSPORT=${transport}: no real email is delivered`);
  if (on("UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS")) add("WARN", "Recipient allow-list", "UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS=true: any address can receive mail (needs institutional approval)");
  else add(allow.length ? "PASS" : "WARN", "Recipient allow-list", allow.length ? `${allow.length} allow-list entr${allow.length === 1 ? "y" : "ies"}${allow.some((a) => a.startsWith("@")) ? ` (domains: ${allow.filter((a) => a.startsWith("@")).join(", ")})` : ""}` : "empty: nobody receives email in production");

  // Institutional sign-in: all or nothing, tenant-pinned.
  if (on("UNIMAIL_OIDC_ENABLED")) {
    const tid = env.UNIMAIL_OIDC_TENANT_ID ?? "";
    for (const k of ["UNIMAIL_OIDC_ISSUER", "UNIMAIL_OIDC_CLIENT_ID", "UNIMAIL_OIDC_CLIENT_SECRET", "UNIMAIL_OIDC_REDIRECT_URI"]) add(env[k] ? "PASS" : "FAIL", k, env[k] ? "set" : "missing while OIDC is enabled");
    const entra = /login\.microsoftonline\.com/.test(env.UNIMAIL_OIDC_ISSUER ?? "") || !!tid;
    if (entra) add(/^[0-9a-f-]{36}$/i.test(tid) ? "PASS" : "FAIL", "Tenant pin", tid ? `tenant ${tid}` : "UNIMAIL_OIDC_TENANT_ID missing: any Microsoft directory could sign in");
    if (tid) add(env.UNIMAIL_OIDC_ISSUER === `https://login.microsoftonline.com/${tid}/v2.0` ? "PASS" : "WARN", "Issuer", `issuer ${env.UNIMAIL_OIDC_ISSUER} (expected the tenant's v2.0 issuer for Entra)`);
    add((env.UNIMAIL_OIDC_REDIRECT_URI ?? "").startsWith(`${web}/api/auth/sso/callback`) ? "PASS" : "FAIL", "Redirect URI", "must be <UNIMAIL_WEB_URL>/api/auth/sso/callback so the session cookie is first-party");
  } else add("PASS", "Institutional sign-in", "disabled");
  if (on("UNIMAIL_STUDENT_SSO_REGISTRATION") && !on("UNIMAIL_OIDC_ENABLED")) add("FAIL", "SSO registration", "UNIMAIL_STUDENT_SSO_REGISTRATION=true without OIDC");
  for (const k of ["UNIMAIL_STUDENT_SSO_REGISTRATION", "UNIMAIL_STUDENT_MAILBOX_REGISTRATION"]) {
    if (!on(k)) continue;
    try { if (!env.UNIMAIL_STUDENT_EMAIL_PATTERN || !new RegExp(env.UNIMAIL_STUDENT_EMAIL_PATTERN).source.includes("(")) throw new Error(); add("PASS", "Student address rule", env.UNIMAIL_STUDENT_EMAIL_PATTERN); }
    catch { add("FAIL", "Student address rule", `${k}=true needs UNIMAIL_STUDENT_EMAIL_PATTERN with a capture group for the student number`); }
    add(env.UNIMAIL_REGISTRATION_UNIVERSITY_ID ? "PASS" : "FAIL", "Registration university", env.UNIMAIL_REGISTRATION_UNIVERSITY_ID ?? `${k}=true needs UNIMAIL_REGISTRATION_UNIVERSITY_ID`);
  }
  if (on("UNIMAIL_STUDENT_MAILBOX_REGISTRATION") && !allow.some((a) => a.startsWith("@")) && !on("UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS")) add("WARN", "Mailbox registration", "enabled, but the allow-list has no student domain: verification emails to students will be refused");
  // Mail2Go ID: passkeys are bound to the RP ID forever — check it against the web origin before enabling.
  if (on("UNIMAIL_ID_ENABLED")) {
    let host = "";
    try { host = new URL(web).hostname; } catch { /* reported above */ }
    const rpId = env.UNIMAIL_ID_RP_ID || host;
    add(rpId && (host === rpId || host.endsWith(`.${rpId}`)) ? "PASS" : "FAIL", "Passkey RP ID", `UNIMAIL_ID_RP_ID=${rpId || "(unset)"} must be ${host || "the web host"} or a parent domain of it (cannot change after launch)`);
    const origins = (env.UNIMAIL_ID_ORIGINS ?? web).split(",").map((v) => v.trim()).filter(Boolean);
    add(origins.length && origins.every((o) => o.startsWith("https://")) ? "PASS" : "FAIL", "Passkey origins", `allowed origins: ${origins.join(", ") || "(none)"} (HTTPS only)`);
    add(real ? "PASS" : "FAIL", "Mail2Go ID email", "enrolment and recovery need a real mail transport");
  }
  // Passwordless email codes (0012): fail closed without a secret, a university, a real transport and a budget.
  if (on("UNIMAIL_OTP_ENABLED")) {
    add((env.UNIMAIL_OTP_SECRET ?? "").trim().length >= 32 ? "PASS" : "FAIL", "OTP secret", (env.UNIMAIL_OTP_SECRET ?? "").trim().length >= 32 ? "UNIMAIL_OTP_SECRET set" : "UNIMAIL_OTP_SECRET missing or shorter than 32 characters: no code is ever sent");
    add(env.UNIMAIL_REGISTRATION_UNIVERSITY_ID ? "PASS" : "FAIL", "OTP university", env.UNIMAIL_REGISTRATION_UNIVERSITY_ID ?? "UNIMAIL_OTP_ENABLED=true needs UNIMAIL_REGISTRATION_UNIVERSITY_ID");
    add(real ? "PASS" : "FAIL", "OTP email", `codes need a real mail transport (now ${transport})`);
    add(env.UNIMAIL_OTP_DAILY_EMAIL_BUDGET ? "PASS" : "WARN", "OTP email budget", env.UNIMAIL_OTP_DAILY_EMAIL_BUDGET ? `${env.UNIMAIL_OTP_DAILY_EMAIL_BUDGET} codes per UTC day` : "UNIMAIL_OTP_DAILY_EMAIL_BUDGET unset (default 1000/day): confirm it fits what your mail server allows");
    if (!on("UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS")) {
      const domains = [env.UNIMAIL_MEMBER_EMAIL_DOMAINS, env.UNIMAIL_STAFF_EMAIL_DOMAINS].flatMap((v) => (v ?? "").split(",")).map((v) => v.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
      const missing = domains.filter((d) => !allow.some((a) => a.toLowerCase() === `@${d}`));
      add(allow.some((a) => a.startsWith("@")) && !missing.length ? "PASS" : "WARN", "OTP recipients", missing.length ? `the recipient allow-list lacks ${missing.map((d) => `@${d}`).join(", ")}: codes to those addresses are refused by the worker` : "every domain that signs in by code must be on the recipient allow-list");
    };
  } else add("PASS", "Email sign-in codes", "disabled (UNIMAIL_OTP_ENABLED is not true)");
  add(env.UNIMAIL_LEGACY_PASSWORD_LOGIN === "false" ? "PASS" : "WARN", "Legacy passwords", env.UNIMAIL_LEGACY_PASSWORD_LOGIN === "false" ? "password sign-in retired" : "Mail2Go password sign-in still accepted (set UNIMAIL_LEGACY_PASSWORD_LOGIN=false once users sign in by code or passkey)");
  if (env.UNIMAIL_REMINDERS_ENABLED === "true") add(env.UNIMAIL_REMINDER_HOURS ? "PASS" : "FAIL", "Reminders", `stages (hours): ${env.UNIMAIL_REMINDER_HOURS ?? "(unset)"}`);
  return out;
}

async function checkDatabase(url: string | undefined, migrationsDir?: string): Promise<Finding[]> {
  const out: Finding[] = [];
  const db = createPostgresConnection(url);
  try {
    await db.connect();
    const present = new Set((await db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`)).rows.map((r) => r.table_name));
    const missing = TABLES.filter((t) => !present.has(t));
    out.push({ level: missing.length ? "FAIL" : "PASS", check: "Schema", detail: missing.length ? `missing tables: ${missing.join(", ")} (run the migration command)` : `${TABLES.length} required tables present` });
    if (present.has("mail2go_schema_migrations") && migrationsDir) {
      const applied = new Set((await db.query<{ name: string }>(`SELECT name FROM mail2go_schema_migrations`)).rows.map((r) => r.name));
      const pending = readdirSync(migrationsDir).filter((m) => !applied.has(m));
      out.push({ level: pending.length ? "FAIL" : "PASS", check: "Migrations", detail: pending.length ? `not applied: ${pending.join(", ")}` : `all ${applied.size} recorded` });
    }
    const role = (await db.query<{ ddl: boolean; super: boolean }>(`SELECT has_schema_privilege(current_user,'public','CREATE') AS ddl, rolsuper AS super FROM pg_roles WHERE rolname=current_user`)).rows[0];
    out.push({ level: role?.super || role?.ddl ? "WARN" : "PASS", check: "Runtime role", detail: role?.super ? "connected as a superuser" : role?.ddl ? "runtime role can create schema objects" : "least-privileged (no DDL)" });
    const admins = (await db.query<{ n: string }>(`SELECT count(*) AS n FROM permission_grants WHERE permission='admin.staff.manage' AND revoked_at IS NULL`)).rows[0].n;
    out.push({ level: Number(admins) ? "PASS" : "WARN", check: "Administrator", detail: Number(admins) ? `${admins} active admin.staff.manage grant(s)` : "no administrator yet (run bootstrap-admin)" });
    if (process.env.UNIMAIL_OTP_ENABLED === "true" && present.has("eligible_identities")) {
      const r = (await db.query<{ students: number; staff: number }>(`SELECT count(*) FILTER (WHERE identity_type='student' AND status='active')::int AS students,count(*) FILTER (WHERE identity_type='staff' AND status='active')::int AS staff FROM eligible_identities WHERE university_id=$1`, [process.env.UNIMAIL_REGISTRATION_UNIVERSITY_ID ?? ""])).rows[0];
      out.push({ level: r.students + r.staff ? "PASS" : "FAIL", check: "Eligibility registry", detail: r.students + r.staff ? `${r.students} active student and ${r.staff} active staff record(s)` : "empty: DEPLOYMENT BLOCKER — import an approved roster (eligibility-import) before enabling email codes" });
    }
    const stuck = (await db.query<{ n: string }>(`SELECT count(*) AS n FROM email_outbox WHERE status IN ('pending','leased') AND created_at < now() - interval '15 minutes'`)).rows[0].n;
    out.push({ level: Number(stuck) ? "WARN" : "PASS", check: "Outbox backlog", detail: `${stuck} message(s) waiting more than 15 minutes${Number(stuck) ? " — is the worker running?" : ""}` });
  } catch (error) {
    out.push({ level: "FAIL", check: "Database", detail: error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/[^@\s]*@/g, "postgresql://***@") : "connection failed" });
  } finally {
    await db.close().catch(() => undefined);
  }
  return out;
}

async function main() {
  const dir = process.argv[2] ?? join(process.cwd(), "backend/prisma/migrations-postgres");
  let migrationsDir: string | undefined = dir;
  try { readdirSync(dir); } catch { migrationsDir = undefined; }
  const findings = [...checkEnvironment(process.env), ...(await checkDatabase(process.env.POSTGRES_RUNTIME_URL, migrationsDir))];
  for (const f of findings) console.log(`${f.level.padEnd(4)}  ${f.check}: ${f.detail}`);
  const fails = findings.filter((f) => f.level === "FAIL").length, warns = findings.filter((f) => f.level === "WARN").length;
  console.log(`\n${fails ? "NOT READY" : "READY"} — ${fails} fail, ${warns} warn`);
  process.exit(fails ? 1 : 0);
}

if (require.main === module) void main();
